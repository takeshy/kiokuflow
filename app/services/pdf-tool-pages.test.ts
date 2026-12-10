import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { extractPdfTextOnServer, withPdfPagesOnServer } from "./pdf-text.server";
import { isPdfToolPageRangeSet, pdfPagesMediaResult, pdfToolPageRangeFromArgs } from "./pdf-tool-pages";

async function buildPdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) doc.addPage().drawText(`page ${i}`, { x: 50, y: 700, font });
  return await doc.save();
}

test("pdfToolPageRangeFromArgs accepts numbers and numeric strings", () => {
  assert.deepEqual(pdfToolPageRangeFromArgs({ fileId: "x" }), { start: 0, end: 0 });
  assert.deepEqual(pdfToolPageRangeFromArgs({ startPage: 2, endPage: "3" }), { start: 2, end: 3 });
  assert.equal(isPdfToolPageRangeSet({ start: 0, end: 0 }), false);
  assert.equal(isPdfToolPageRangeSet({ start: 0, end: 4 }), true);
  for (const args of [{ startPage: 0 }, { startPage: 1.5 }, { endPage: "two" }, { startPage: 3, endPage: 2 }]) {
    assert.ok("error" in pdfToolPageRangeFromArgs(args), JSON.stringify(args));
  }
});

test("pdfPagesMediaResult sends only the range and reports the page count in its name", async () => {
  const result = await pdfPagesMediaResult(await buildPdf(4), "docs/book.pdf", { start: 2, end: 3 }, 20 * 1024 * 1024, withPdfPagesOnServer);
  assert.ok("__mediaData" in result);
  assert.equal(result.__mediaData.fileName, "book (pages 2-3 of 4).pdf");
  assert.equal(result.__mediaData.mimeType, "application/pdf");
  const excerpt = await PDFDocument.load(Buffer.from(result.__mediaData.base64, "base64"));
  assert.equal(excerpt.getPageCount(), 2);
});

test("pdfPagesMediaResult clamps endPage, rejects a start past the end, and enforces the size limit", async () => {
  const pdf = await buildPdf(4);
  const clamped = await pdfPagesMediaResult(pdf, "book.pdf", { start: 3, end: 99 }, 20 * 1024 * 1024, withPdfPagesOnServer);
  assert.ok("__mediaData" in clamped);
  assert.equal(clamped.__mediaData.fileName, "book (pages 3-4 of 4).pdf");
  const past = await pdfPagesMediaResult(pdf, "book.pdf", { start: 5, end: 0 }, 20 * 1024 * 1024, withPdfPagesOnServer);
  assert.ok("error" in past && /exceeds the 4 pages/.test(past.error));
  const tooLarge = await pdfPagesMediaResult(pdf, "book.pdf", { start: 1, end: 4 }, 10, withPdfPagesOnServer);
  assert.ok("error" in tooLarge && /narrower page range/.test(tooLarge.error));
});

test("a native excerpt from an encrypted PDF that opens without a password retains the selected text", async () => {
  // Two synthetic text pages, owner-encrypted with an empty opening password.
  const source = await readFile(new URL("./__fixtures__/readable-encrypted.pdf", import.meta.url));
  const result = await pdfPagesMediaResult(source, "encrypted.pdf", { start: 2, end: 2 }, 20 * 1024 * 1024, withPdfPagesOnServer);
  assert.ok("__mediaData" in result);
  const bytes = Uint8Array.from(Buffer.from(result.__mediaData.base64, "base64"));
  const excerpt = await extractPdfTextOnServer(bytes, total => ({ from: 1, to: total }));
  assert.equal(excerpt.totalPages, 1);
  assert.equal(excerpt.pages[0].text.trim(), "Introduction in an encrypted PDF");
});

test("internal link destinations never pull an unselected page or catalog attachment into a native excerpt", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  page.drawText("Introduction");
  const target = doc.addPage();
  target.drawText("Next chapter");
  const ctx = doc.context;
  const image = ctx.register(ctx.stream(new Uint8Array(180_000), {
    Type: "XObject", Subtype: "Image", Width: 300, Height: 200, ColorSpace: "DeviceRGB", BitsPerComponent: 8,
  }));
  target.node.setXObject(PDFName.of("Photo"), image);
  target.node.addContentStream(ctx.register(ctx.flateStream("q 100 0 0 100 0 0 cm /Photo Do Q")));
  for (const action of [{ Dest: [target.ref, "Fit"] }, { A: { S: "GoTo", D: [target.ref, "Fit"] } }]) {
    page.node.addAnnot(ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [5, 5, 30, 15], ...action })));
  }
  await doc.attach(Uint8Array.of(1, 2, 3), "unrelated.bin");
  const result = await pdfPagesMediaResult(await doc.save(), "linked.pdf", { start: 1, end: 1 }, 16 * 1024, withPdfPagesOnServer);
  assert.ok("__mediaData" in result);
  const bytes = Uint8Array.from(Buffer.from(result.__mediaData.base64, "base64"));
  const excerpt = await PDFDocument.load(bytes);
  assert.equal(excerpt.getPageCount(), 1);
  assert.equal(excerpt.catalog.has(PDFName.of("Names")), false);
  const read = await extractPdfTextOnServer(bytes, () => ({ from: 1, to: 1 }));
  assert.equal(read.pages[0].text.trim(), "Introduction");
});
