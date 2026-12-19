import type { PDFOperatorList, TextContent, TextItem } from "pdfjs-dist/types/src/display/api";

function horizontal(item: TextItem) {
  const [a, b, c, d] = item.transform;
  return item.dir === "ltr" && a > 0 && d > 0 && !b && !c && item.width > 0;
}

// Restrict splitting to simple horizontal text. Keep clusters and scripts
// requiring contextual shaping intact.
function canSplit(item: TextItem) {
  return horizontal(item) && item.str.length > 1 &&
    /^[\p{Script=Latin}\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Common}]+$/u.test(item.str) &&
    !/[\uD800-\uDFFF]/.test(item.str);
}

export function needsGlyphWidths(content: TextContent) {
  return content.items.some(item => "str" in item && canSplit(item));
}

// One text item can span several showText calls and even font subsets.
// Keep offsets in UTF-16, like TextItem.str and DOM ranges.
function glyphWidths(ops: PDFOperatorList, showText: number) {
  let text = "";
  const widths: number[] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] !== showText) continue;
    const glyphs = ops.argsArray[i]?.[0];
    if (!Array.isArray(glyphs)) continue;
    for (const glyph of glyphs) {
      if (typeof glyph === "number") {
        // TJ advances use thousandths of an em with reversed sign.
        // PDF.js extracts gaps of 0.102–0.6 em as spaces inside a run.
        if (glyph <= -102 && glyph >= -600 && !text.endsWith(" ")) {
          text += " ";
          widths.push(-glyph);
        } else if (widths.length) {
          widths[widths.length - 1] -= glyph;
        }
      } else if (glyph?.unicode) {
        text += glyph.unicode;
        widths.push(glyph.width);
        while (widths.length < text.length) widths.push(0);
      }
    }
  }
  return { text, widths };
}

type Measure = (family: string, char: string) => number;

// PDF.js stretches a substitute font to the width of a whole run. Its ends
// line up, but carets inside it can drift by several characters. Split only
// where the relative advances disagree by more than a fraction of an em.
function splitRun(item: TextItem, widths: number[], family: string, measure: Measure): TextItem[] {
  const total = widths.reduce((sum, width) => sum + width, 0);
  const unit = item.transform[0] / 1000;
  if (widths.some(w => !(w > 0)) || Math.abs(total * unit - item.width) > item.width * 0.03) return [item];

  // Keep the range of scale factors that still put every previous caret
  // within tolerance. When the next glyph would break that constraint,
  // finish the previous span and begin another at its exact PDF position.
  const tolerance = item.height * 0.06;
  const parts: TextItem[] = [];
  let start = 0, offset = 0, pdf = 0, browser = 0;
  let min = 0, max = Infinity;
  for (let i = 0; i < widths.length; i++) {
    const advance = widths[i] * item.width / total;
    const measured = measure(family, item.str[i]);
    if (!(measured > 0)) return [item];
    const ratio = (pdf + advance) / (browser + measured);
    if (ratio < min || ratio > max) {
      const transform = item.transform.slice();
      transform[4] += offset;
      parts.push({ ...item, transform, str: item.str.slice(start, i), width: pdf, hasEOL: false });
      start = i;
      offset += pdf;
      pdf = browser = min = 0;
      max = Infinity;
    }
    pdf += advance;
    browser += measured;
    min = Math.max(min, (pdf - tolerance) / browser);
    max = Math.min(max, (pdf + tolerance) / browser);
  }
  if (!start) return [item];
  const transform = item.transform.slice();
  transform[4] += offset;
  parts.push({ ...item, transform, str: item.str.slice(start), width: item.width - offset });
  return parts;
}

export function alignPdfText(content: TextContent, ops: PDFOperatorList, showText: number, measure: Measure): TextContent {
  const { text, widths } = glyphWidths(ops, showText);
  let cursor = 0;
  let unmatched = 0;
  const items: TextContent["items"] = [];
  for (const item of content.items) {
    if (!("str" in item) || !item.str) {
      items.push(item);
      continue;
    }
    // Text extraction can insert spaces or reorder characters. Only use a
    // match near the current drawing position, with a matching total width.
    const start = text.slice(cursor, cursor + unmatched + item.str.length + 32).indexOf(item.str);
    if (start === -1) {
      // Leave room to resynchronize after a differently encoded line.
      unmatched += item.str.length;
      items.push(item);
      continue;
    }
    cursor += start + item.str.length;
    unmatched = 0;
    if (!canSplit(item)) {
      items.push(item);
      continue;
    }
    const family = content.styles[item.fontName].fontFamily;
    const advances = widths.slice(cursor - item.str.length, cursor);
    for (const part of splitRun(item, advances, family, measure)) items.push(part);
  }
  return { ...content, items };
}

export function createTextMeasure(ctx: CanvasRenderingContext2D): Measure {
  const widths = new Map<string, number>();
  return (family, char) => {
    const key = family + char;
    if (!widths.has(key)) {
      ctx.font = `100px ${family}`;
      widths.set(key, ctx.measureText(char).width);
    }
    return widths.get(key)!;
  };
}

// PDF.js measures at device resolution and skips scaling single characters.
// Measure at the actual CSS size, batching layout reads before style writes.
export function fitTextWidths(content: TextContent, spans: HTMLElement[], scale: number) {
  const adjustments: [HTMLElement, number][] = [];
  let index = 0;
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const span = spans[index++];
    if (!span?.isConnected || !horizontal(item)) continue;
    const width = parseFloat(getComputedStyle(span).width);
    if (width > 0) adjustments.push([span, item.width * scale / width]);
  }
  for (const [span, ratio] of adjustments) span.style.setProperty("--scale-x", String(ratio));
}
