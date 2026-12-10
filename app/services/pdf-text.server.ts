import { createRequire } from "node:module";
import path from "node:path";
import { createPdfjsTextExtractor, createPdfOutlineReader } from "~/engine/pdfPages";

/** pdf.js text extraction on the server, using its Node (legacy) build. */
async function loadPdfjs() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  return {
    pdfjs: pdfjs as unknown as typeof import("pdfjs-dist"),
    options: {
      cMapUrl: `${root}/cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${root}/standard_fonts/`,
    },
  };
}

export const extractPdfTextOnServer = createPdfjsTextExtractor(loadPdfjs);
export const readPdfOutlineOnServer = createPdfOutlineReader(loadPdfjs);

// Keep one tool response within a small part of the open model's context.
const MAX_PDF_TEXT_BYTES = 16 * 1024;
const NO_TEXT = "[No extractable text on this page. Use a PDF-capable model to read scanned pages.]";

async function boundedPageText(page: import("pdfjs-dist").PDFPageProxy, budget: number): Promise<string | null> {
  let text = "";
  let bytes = 0;
  function append(chunk: import("pdfjs-dist/types/src/display/api").TextContent) {
    for (const item of chunk.items) {
      if (!("str" in item)) continue;
      const part = item.str + (item.hasEOL ? "\n" : "");
      bytes += Buffer.byteLength(part);
      if (bytes > budget) return false;
      text += part;
    }
    return true;
  }
  if (page.isPureXfa) {
    if (!append(await page.getTextContent())) return null;
  } else {
    const reader = page.streamTextContent().getReader();
    let fits = true;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        // Drain the current page before destroying the PDF.js worker. Discard
        // all subsequent chunks once full, and never open the following page.
        if (fits) fits = append(value);
      }
      if (!fits) return null;
    } finally {
      reader.releaseLock();
    }
  }
  const content = text.trim() || NO_TEXT;
  return Buffer.byteLength(content) <= budget ? content : null;
}

/** Return complete, labelled source pages. Stop reading as soon as the next page does not fit. */
export async function pdfTextForOpenModel({ fileName, base64, startPage = 1 }: { fileName: string; base64: string; startPage?: number }) {
  try {
    const { pdfjs, options } = await loadPdfjs();
    const task = pdfjs.getDocument({ ...options, data: Uint8Array.from(Buffer.from(base64, "base64")) });
    try {
      const doc = await task.promise;
      let content = "";
      let remaining = MAX_PDF_TEXT_BYTES;
      for (let i = 0; i < doc.numPages; i++) {
        const number = startPage + i;
        const label = `${i ? "\n\n" : ""}[Page ${number}]\n`;
        const pageBudget = remaining - label.length;
        const page = await doc.getPage(i + 1);
        const text = await boundedPageText(page, pageBudget);
        if (text === null) {
          if (!content) return { fileName, error: `Page ${number} alone exceeds the text budget. Use a PDF-capable model to read this page.` };
          return { fileName, content, truncated: true, nextPage: number, requestedEndPage: startPage + doc.numPages - 1 };
        }
        content += label + text;
        remaining -= label.length + Buffer.byteLength(text);
        page.cleanup();
      }
      return { fileName, content };
    } finally {
      await task.destroy();
    }
  } catch {
    return { fileName, error: "Could not extract text from the PDF pages." };
  }
}
