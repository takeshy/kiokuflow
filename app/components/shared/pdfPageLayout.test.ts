import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PdfPageLayout } from "./pdfPageLayout";

describe("PDF page layout", () => {
  it("locates distant pages including gaps and the document boundaries", () => {
    const layout = new PdfPageLayout(2048, 1.5, 400);
    const top = 1900 * 612;
    assert.equal(layout.pageAt(-12), 1);
    assert.equal(layout.pageAt(top - 1), 1900);
    assert.equal(layout.pageAt(top), 1901);
    assert.equal(layout.pageAt(layout.top(2049)), 2048);
  });

  it("keeps measured page proportions when resizing a mixed-size document", () => {
    const layout = new PdfPageLayout(2048, 1.5, 400);
    const previousTop = layout.top(1901);
    assert.equal(layout.measure(300, 0.75), true);
    assert.equal(layout.top(1901), previousTop - 300);
    assert.equal(layout.measure(300, 0.75), false);
    layout.width = 800;
    assert.equal(layout.height(300), 600);
    assert.equal(layout.height(301), 1200);
    assert.equal(layout.pageAt(layout.top(1901) + 600), 1901);
  });
});
