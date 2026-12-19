import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TextContent, TextItem } from "pdfjs-dist/types/src/display/api";
import { alignPdfText, needsGlyphWidths } from "./pdfTextLayout";

const showText = 44;
const item: TextItem = {
  str: "選択iiii範囲", dir: "ltr", transform: [10, 0, 0, 10, 30, 50],
  width: 50, height: 10, fontName: "font", hasEOL: true,
};
function content(...items: TextItem[]): TextContent {
  return { items, styles: { font: { fontFamily: "monospace", ascent: 1, descent: 0, vertical: false } }, lang: "ja" };
}
function glyphs(text: string, width: number) {
  return Array.from(text, unicode => ({ unicode, width }));
}

describe("PDF selection layout", () => {
  it("anchors mixed-width text to PDF advances across drawing operations without changing the quote", () => {
    const ops = {
      fnArray: [showText, showText],
      argsArray: [[glyphs("選択", 1000)], [[...glyphs("iiii", 250), ...glyphs("範囲", 1000)]]],
    };
    const { items } = alignPdfText(content(item), ops, showText, () => 10);
    assert.deepEqual(items, [
      { ...item, str: "選択", width: 20, hasEOL: false },
      { ...item, str: "iiii", width: 10, transform: [10, 0, 0, 10, 50, 50], hasEOL: false },
      { ...item, str: "範囲", width: 20, transform: [10, 0, 0, 10, 60, 50] },
    ]);
    assert.equal(alignPdfText(content(item), ops, showText, (_, c) => c === "i" ? 2.5 : 10).items[0], item);
  });

  it("accounts for kerning and spaces represented as TJ offsets", () => {
    const line = { ...item, str: "AV 語", width: 22 };
    const ops = {
      fnArray: [showText],
      argsArray: [[[...glyphs("A", 500), 50, ...glyphs("V", 500), -250, ...glyphs("語", 1000)]]],
    };
    const { items } = alignPdfText(content(line), ops, showText, () => 10);
    assert.deepEqual(items.at(-1), { ...line, str: "語", width: 10, transform: [10, 0, 0, 10, 42, 50] });
  });

  it("resumes alignment after an unmatched line", () => {
    const first = { ...item, str: "normalized ".repeat(10) };
    const ops = {
      fnArray: [showText, showText],
      argsArray: [[glyphs("original ".repeat(10), 500)], [[...glyphs("選択", 1000), ...glyphs("iiii", 250), ...glyphs("範囲", 1000)]]],
    };
    const { items } = alignPdfText(content(first, item), ops, showText, () => 10);
    assert.equal(items[0], first);
    assert.deepEqual(items.map(part => "str" in part && part.str), [first.str, "選択", "iiii", "範囲"]);
  });

  it("preserves unmatched runs and skips vertical, rotated and composed text", () => {
    const source = content(item, { ...item, str: "これです", width: 20 });
    const ops = { fnArray: [showText], argsArray: [[glyphs("これです", 1000)]] };
    assert.deepEqual(alignPdfText(source, ops, showText, () => 10), source);
    assert.equal(needsGlyphWidths(content(
      { ...item, dir: "ttb" }, { ...item, transform: [0, 10, -10, 0, 50, 30] },
      { ...item, str: "e\u0301" }, { ...item, str: "絵😀" },
    )), false);
  });
});
