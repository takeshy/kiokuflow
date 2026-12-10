import { createPdfPageSource, createPdfjsTextExtractor, createPdfOutlineReader, createPdfToolTextReader } from "../pdfPages";

/**
 * pdf.js text extraction in the browser. pdfjs-dist sets up its worker at module
 * scope, so it is imported on first use to keep it out of the server bundle.
 */
async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  }
  // CJK PDFs can need Adobe character maps; PdfViewer serves them from here too.
  const assetBase = `${import.meta.env.BASE_URL}pdfjs/${pdfjs.version}/`;
  return {
    pdfjs,
    options: {
      cMapUrl: `${assetBase}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${assetBase}standard_fonts/`,
      wasmUrl: `${assetBase}wasm/`,
    },
  };
}

export const withPdfPagesInBrowser = createPdfPageSource(loadPdfjs);
export const extractPdfTextInBrowser = createPdfjsTextExtractor(loadPdfjs);
export const readPdfOutlineInBrowser = createPdfOutlineReader(loadPdfjs);
export const readPdfToolTextInBrowser = createPdfToolTextReader(loadPdfjs);
