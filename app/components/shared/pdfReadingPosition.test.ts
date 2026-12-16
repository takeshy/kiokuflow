import assert from "node:assert/strict";
import test from "node:test";
import { PdfReadingPosition } from "./pdfReadingPosition";

test("the last page and fractional position survive reopen only for the matching file and revision", t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const book = () => new PdfReadingPosition(null, "file", "revision");
  const reading = book();
  reading.record({ page: 4, offset: 0.3 });
  reading.record({ page: 4, offset: 0.72 });
  reading.flush();
  assert.deepEqual(book().restore(5), { page: 4, offset: 0.72 });
  assert.equal(book().restore(3), undefined);
  assert.equal(new PdfReadingPosition(null, "other", "revision").restore(5), undefined);
  assert.equal(new PdfReadingPosition("project:a/b", "file", "revision").restore(5), undefined);
  assert.equal(new PdfReadingPosition(null, "file", "new").restore(5), undefined);

  const key = [...storage.keys()][0];
  for (const bad of ["{", "null", '{"page":-2,"offset":0,"fingerprint":"revision"}',
    '{"page":1,"offset":1.5,"fingerprint":"revision"}']) {
    storage.set(key, bad);
    assert.equal(book().restore(5), undefined);
  }
});

test("blocked storage does not prevent reading", t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const reading = new PdfReadingPosition(null, "file", "revision");
  assert.equal(reading.restore(5), undefined);
  reading.record({ page: 4, offset: 0 });
  assert.doesNotThrow(reading.flush);
});
