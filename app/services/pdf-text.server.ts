import { createRequire } from "node:module";
import path from "node:path";
import { createPdfPageSource, createPdfjsTextExtractor, createPdfOutlineReader, createPdfToolTextReader } from "~/engine/pdfPages";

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

export const withPdfPagesOnServer = createPdfPageSource(loadPdfjs);
export const extractPdfTextOnServer = createPdfjsTextExtractor(loadPdfjs);
export const readPdfOutlineOnServer = createPdfOutlineReader(loadPdfjs);

export const readPdfToolTextOnServer = createPdfToolTextReader(loadPdfjs);

export async function pdfTextForOpenModel({ fileName, base64, startPage = 1 }: { fileName: string; base64: string; startPage?: number }) {
  try {
    return await readPdfToolTextOnServer(Buffer.from(base64, "base64"), fileName, 0, 0, startPage - 1);
  } catch {
    return { fileName, error: "Could not extract text from the PDF pages." };
  }
}
