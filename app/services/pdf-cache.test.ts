import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { type TestContext } from "node:test";
import { isLargeFile } from "kiokuflow-sync-core/files";
import { cacheDrivePdf, InvalidPdfError, loadPdfForView, manualCacheRoute, pdfCacheLimit, retainLargePdf } from "./pdf-cache";
import { commitIncrementalPull, getAllCachedFileIds, getAllCachedFiles, getStoredFile, readSyncFiles } from "./indexeddb-cache-drive";

const MiB = 1024 ** 2;
const pdf = (size: number) => ({ name: "book.PDF", size: String(size) });

test("desktop permits PDF previews up to 200 MiB without raising the sync or mobile limits", () => {
  assert.equal(pdfCacheLimit(false), 200 * MiB);
  assert.equal(pdfCacheLimit(true), 20 * MiB);
  assert.equal(isLargeFile(20 * MiB + 1), true);
  assert.equal(manualCacheRoute(pdf(20 * MiB), false), "batch");
  assert.equal(manualCacheRoute(pdf(20 * MiB + 1), false), "pdf");
  assert.equal(manualCacheRoute(pdf(200 * MiB), false), "pdf");
  assert.equal(manualCacheRoute(pdf(200 * MiB + 1), false), "skip");
  assert.equal(manualCacheRoute({ mimeType: "application/pdf" }, false), "pdf");
  assert.equal(manualCacheRoute(pdf(1), true), "skip");
  assert.equal(manualCacheRoute(pdf(21 * MiB), true), "skip");
  assert.equal(manualCacheRoute({ ...pdf(21 * MiB), name: "book.epub" }, false), "skip");
  assert.equal(manualCacheRoute({ name: "a.txt", size: "123" }, true), "batch");
});

function browser(t: TestContext, mobile: boolean) {
  const original = globalThis.window;
  const events: string[] = [];
  globalThis.window = {
    matchMedia: () => ({ matches: mobile }),
    dispatchEvent: (event: CustomEvent) => events.push(event.detail.fileId),
  } as unknown as Window & typeof globalThis;
  t.after(() => { globalThis.window = original; });
  return events;
}

const header = "%PDF-1.7\n";
const large = new Blob([header, new Uint8Array(20 * MiB)]);
const open = (id: string) => loadPdfForView(id, "book.PDF", new AbortController().signal);

test("desktop preview survives an offline reopen and a matching full pull, then expires on change", async t => {
  const events = browser(t, false);
  let downloads = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/api/google/picker") return Response.json({ accessToken: "token" });
    if (++downloads > 1) throw new Error("offline");
    return new Response(large);
  });
  const bytes = await open("preview");
  assert.equal(bytes.length, large.size);
  assert.deepEqual(events, ["preview"]);
  const checksum = createHash("md5").update(bytes).digest("hex");
  const cached = await getStoredFile("preview");
  assert.ok(cached?.encoding === "blob" && cached.previewOnly);
  assert.equal(cached.content.size, large.size);
  assert.equal(cached.md5Checksum, checksum);
  assert.equal((await getAllCachedFileIds()).has("preview"), true);
  assert.equal((await getAllCachedFiles()).some(f => f.fileId === "preview"), false);
  assert.equal((await readSyncFiles(["preview"], file => file.md5Checksum)).get("preview"), checksum);
  assert.equal((await readSyncFiles(["preview"], () => true, true)).size, 0);

  const remote = { ...pdf(large.size), name: "renamed.pdf", md5Checksum: checksum, modifiedTime: "now" };
  assert.equal(await retainLargePdf("preview", remote, false), true);
  assert.equal((await getStoredFile("preview"))?.fileName, "renamed.pdf");
  assert.deepEqual(await open("preview"), bytes);
  assert.equal(downloads, 1);
  assert.equal(await retainLargePdf("preview", remote, true), false);
  const changed = { ...remote, md5Checksum: "different" };
  assert.equal(await retainLargePdf("preview", changed, false), false);
  await commitIncrementalPull([{ fileId: "preview", action: "evict", entry: changed }], []);
  assert.equal(await getStoredFile("preview"), undefined);
});

test("manual PDF download checks real sizes and headers and is available offline", async t => {
  const events = browser(t, false);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  await cacheDrivePdf("large", "book.pdf", new Response(large));
  assert.equal((await open("large")).byteLength, large.size);
  await cacheDrivePdf("oversized", "book.pdf", new Response(header, { headers: { "Content-Length": String(200 * MiB + 1) } }));
  await assert.rejects(cacheDrivePdf("invalid", "book.pdf", new Response("not PDF data")), InvalidPdfError);
  assert.deepEqual(events, ["large"]);
  assert.equal(await getStoredFile("oversized"), undefined);
  assert.equal(await getStoredFile("invalid"), undefined);
});

test("mobile opens large PDFs without storing them and still caches small PDFs", async t => {
  const events = browser(t, true);
  t.mock.method(globalThis, "fetch", async (url: string) => url === "/api/google/picker"
    ? Response.json({ accessToken: "token" }) : new Response(url.includes("small") ? header : large));
  assert.equal((await open("mobile")).byteLength, large.size);
  assert.equal(await getStoredFile("mobile"), undefined);
  await open("small");
  assert.deepEqual(events, ["small"]);
  const small = await getStoredFile("small");
  assert.ok(small?.encoding === "blob" && !small.previewOnly);
  assert.equal(await small.content.text(), header);
});
