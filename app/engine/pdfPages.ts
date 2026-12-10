import { PDFDocument } from "pdf-lib";
import type { ExecutionContext, FileExplorerData, WorkflowNode } from "./types";
import { replaceVariables } from "./handlers/utils";
import { bytesToBase64 } from "~/utils/media-utils";

/** Text of one PDF page, 1-based. */
export interface PdfPageText {
  number: number;
  text: string;
}

/**
 * Loads a PDF once, picks the page range from its page count, and extracts the
 * text layer of those pages. pdf.js loads differently in the browser and on the
 * server, so each executor passes its own implementation.
 */
export type PdfTextExtractor = (
  bytes: Uint8Array,
  selectRange: (totalPages: number) => { from: number; to: number },
) => Promise<{ totalPages: number; from: number; to: number; pages: PdfPageText[] }>;

const PDF_PAGE_PROPERTIES = ["startPage", "endPage", "format", "savePageCountTo", "saveEndPageTo"];

/**
 * A drive-read of a PDF uses the page-range reader only when it asks for one of
 * its properties; otherwise the whole file comes back as FileExplorerData.
 */
export function wantsPdfPages(node: WorkflowNode, fileName: string, mimeType: string): boolean {
  return (mimeType === "application/pdf" || /\.pdf$/i.test(fileName)) &&
    PDF_PAGE_PROPERTIES.some((key) => !!node.properties[key]);
}

function pageProperty(node: WorkflowNode, key: string, context: ExecutionContext): number {
  const value = replaceVariables(node.properties[key] || "", context).trim();
  if (!value) return 0;
  const page = Number(value);
  if (!Number.isInteger(page) || page < 1) {
    throw new Error(`${node.type} ${key} must be a positive integer: ${value}`);
  }
  return page;
}

/**
 * Clamps a requested range to a document of totalPages pages. Zero means the
 * first or last page, and an endPage past the last page is clamped, so a
 * workflow can loop over fixed-size chunks without knowing the page count.
 */
export function resolvePdfPageRange(
  startPage: number,
  endPage: number,
  totalPages: number,
  path: string,
): { from: number; to: number } {
  const from = startPage || 1;
  if (from > totalPages) {
    throw new Error(`startPage ${from} exceeds the ${totalPages} pages of "${path}"`);
  }
  const to = endPage && endPage < totalPages ? endPage : totalPages;
  return { from, to };
}

interface PdfPageSource {
  totalPages: number;
  extract(from: number, to: number): Promise<Uint8Array>;
}
export type WithPdfPages = <T>(bytes: Uint8Array, read: (source: PdfPageSource) => Promise<T>) => Promise<T>;

async function copyPlainPages(doc: PDFDocument, from: number, to: number) {
  const excerpt = await PDFDocument.create();
  const pages = await excerpt.copyPages(doc, Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i));
  for (const page of pages) excerpt.addPage(page);
  return excerpt.save();
}

/** Use the PDF.js page editor for encrypted streams and page annotations.
 * Its destination mapping drops links outside the selection. pdf-lib can
 * copy plain pages without annotations directly, without loading a worker. */
export function createPdfPageSource(load: LoadPdfjs): WithPdfPages {
  return async (bytes, read) => {
    // pdf-lib rejects encrypted PDFs by default. Never feed encrypted streams to copyPages.
    const plain = await PDFDocument.load(bytes).catch(() => undefined);
    if (plain && plain.getPages().every(page => !page.node.Annots()?.size())) {
      return read({ totalPages: plain.getPageCount(), extract: (from, to) => copyPlainPages(plain, from, to) });
    }
    const { pdfjs, options } = await load();
    const task = pdfjs.getDocument({ ...options, data: Uint8Array.from(bytes) });
    try {
      const doc = await task.promise;
      // The page editor also exports document-level embedded files. Excerpts
      // are page-only, so omit this material even when it occurs in a portfolio.
      const attachments = await doc.getAttachments();
      return await read({
        totalPages: doc.numPages,
        async extract(from, to) {
          if (attachments?.size && !plain) {
            // Keep only the visible pages of an encrypted portfolio. Copying its
            // encrypted object streams with pdf-lib would corrupt their contents.
            const excerpt = await PDFDocument.create();
            for (let i = from; i <= to; i++) {
              const page = await doc.getPage(i);
              const { width, height } = page.getViewport({ scale: 1 });
              const image = await excerpt.embedJpg(await renderToolPage(doc, page));
              excerpt.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
              page.cleanup();
            }
            return excerpt.save();
          }
          const data = await doc.extractPages([{ document: null, includePages: [[from - 1, to - 1]] }]);
          if (!data?.length) throw new Error("Could not extract the selected PDF pages.");
          if (attachments?.size) return copyPlainPages(await PDFDocument.load(data), 1, to - from + 1);
          return data;
        },
      });
    } finally {
      await task.destroy();
    }
  };
}

/** Names the excerpt of a PDF so different ranges of one file stay distinct. */
export function pdfPagesFileName(fileName: string, from: number, to: number): string {
  return `${fileName.replace(/\.[^./]+$/, "")} (pages ${from}-${to}).pdf`;
}

/**
 * drive-read on a PDF: reads startPage..endPage as its "[Page N]"-labelled text
 * layer or, with format: pdf, as an excerpt PDF (FileExplorerData) for command
 * attachments. savePageCountTo and saveEndPageTo return the page count and the
 * last page read; with only savePageCountTo it counts pages without reading text.
 * Returns a summary for the run log, which never holds the excerpt bytes.
 */
export async function readPdfForWorkflow(
  node: WorkflowNode,
  context: ExecutionContext,
  file: { id?: string; name: string },
  bytes: Uint8Array,
  extractText: PdfTextExtractor,
  withPages: WithPdfPages,
): Promise<Record<string, unknown>> {
  const saveTo = node.properties["saveTo"];
  const savePageCountTo = node.properties["savePageCountTo"];
  const saveEndPageTo = node.properties["saveEndPageTo"];
  if (!saveTo && !savePageCountTo && !saveEndPageTo) {
    throw new Error("drive-read node missing 'saveTo' property");
  }
  const format = replaceVariables(node.properties["format"] || "", context).trim() || "text";
  if (format !== "text" && format !== "pdf") {
    throw new Error(`drive-read format must be text or pdf: ${format}`);
  }
  const startPage = pageProperty(node, "startPage", context);
  const endPage = pageProperty(node, "endPage", context);
  if (startPage && endPage && startPage > endPage) {
    throw new Error("drive-read startPage must be less than or equal to endPage");
  }

  if (!saveTo && !saveEndPageTo) {
    const totalPages = await withPages(bytes, async source => source.totalPages);
    context.variables.set(savePageCountTo!, totalPages);
    return { path: file.name, totalPages };
  }

  if (format === "text") {
    const { totalPages, from, to, pages } = await extractText(
      bytes,
      (total) => resolvePdfPageRange(startPage, endPage, total, file.name),
    );
    const text = pages
      .map((page) => ({ number: page.number, text: page.text.trim() }))
      .filter((page) => page.text)
      .map((page) => `[Page ${page.number}]\n${page.text}`)
      .join("\n\n");
    if (saveTo) context.variables.set(saveTo, text);
    if (savePageCountTo) context.variables.set(savePageCountTo, totalPages);
    if (saveEndPageTo) context.variables.set(saveEndPageTo, to);
    return { path: file.name, totalPages, startPage: from, endPage: to, text };
  }

  const { totalPages, from, to, excerpt } = await withPages(bytes, async source => {
    const { from, to } = resolvePdfPageRange(startPage, endPage, source.totalPages, file.name);
    return { totalPages: source.totalPages, from, to, excerpt: await source.extract(from, to) };
  });
  const basename = pdfPagesFileName(file.name.split("/").pop() || file.name, from, to);
  const fileData: FileExplorerData = {
    ...(file.id ? { id: file.id } : {}),
    path: file.name,
    basename,
    name: basename.replace(/\.pdf$/, ""),
    extension: "pdf",
    mimeType: "application/pdf",
    contentType: "binary",
    data: bytesToBase64(excerpt),
  };
  if (saveTo) context.variables.set(saveTo, JSON.stringify(fileData));
  if (savePageCountTo) context.variables.set(savePageCountTo, totalPages);
  if (saveEndPageTo) context.variables.set(saveEndPageTo, to);
  return { path: file.name, totalPages, startPage: from, endPage: to, fileName: basename };
}

type Pdfjs = typeof import("pdfjs-dist");
type LoadPdfjs = () => Promise<{ pdfjs: Pdfjs; options: Record<string, unknown> }>;

// Allow for the second layer of JSON escaping in OpenAI Live's data-channel event.
const LIVE_OUTLINE_BYTES = 6 * 1024;

async function readOutline(doc: import("pdfjs-dist").PDFDocumentProxy, startBookmark?: number) {
  const tree = await doc.getOutline();
  const stack = [{ items: tree ?? [], index: 0 }];
  const outline: Array<{ title: string; depth: number; page?: number; titleTruncated?: boolean }> = [];
  const result = { totalPages: doc.numPages, outline };
  let bookmark = 0;
  // Reserve room for the result object, array delimiters and continuation fields.
  let remaining = LIVE_OUTLINE_BYTES - 128;
  const encoder = new TextEncoder();
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index === frame.items.length) {
      stack.pop();
      continue;
    }
    const item = frame.items[frame.index++];
    const depth = stack.length - 1;
    if (item.items.length) stack.push({ items: item.items, index: 0 });
    if (++bookmark < (startBookmark ?? 1)) continue;

    let pageIndex: number | undefined;
    try {
      const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
      const target = dest?.[0];
      if (typeof target === "number") pageIndex = target;
      else if (target) pageIndex = await doc.getPageIndex(target);
    } catch {
      // A broken bookmark may still have children with valid destinations.
    }
    const page = pageIndex != null && Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < doc.numPages ? pageIndex + 1 : undefined;
    const entry = { title: item.title, depth, page };
    if (startBookmark !== undefined) {
      const clipped = item.title.length > 256;
      const liveEntry = clipped ? { ...entry, title: item.title.slice(0, 256), titleTruncated: true } : entry;
      const size = encoder.encode(JSON.stringify(liveEntry)).length + 1;
      if (size > remaining) return { ...result, truncated: true, nextBookmark: bookmark };
      remaining -= size;
      outline.push(liveEntry);
    } else {
      outline.push(entry);
    }
  }
  return result;
}

export function createPdfOutlineReader(load: LoadPdfjs) {
  return async (bytes: Uint8Array, startBookmark?: number) => {
    try {
      const { pdfjs, options } = await load();
      const task = pdfjs.getDocument({ ...options, data: bytes.slice() });
      try {
        return await readOutline(await task.promise, startBookmark);
      } finally {
        await task.destroy();
      }
    } catch {
      return { error: "Could not read the PDF bookmarks. Try reading the contents page or a page range. A locked PDF may need to be unlocked first." };
    }
  };
}

/**
 * Builds a PdfTextExtractor on pdf.js. `load` supplies the module and the
 * getDocument options (character maps, standard fonts) for the running side.
 */
export function createPdfjsTextExtractor(
  load: LoadPdfjs,
): PdfTextExtractor {
  return async (bytes, selectRange) => {
    const { pdfjs, options } = await load();
    // getDocument transfers the buffer to its worker; keep the caller's bytes intact.
    const task = pdfjs.getDocument({ ...options, data: bytes.slice() });
    try {
      const doc = await task.promise;
      const { from, to } = selectRange(doc.numPages);
      const pages: PdfPageText[] = [];
      for (let number = from; number <= to; number++) {
        const content = await (await doc.getPage(number)).getTextContent();
        const text = content.items
          .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
          .join("");
        pages.push({ number, text });
      }
      return { totalPages: doc.numPages, from, to, pages };
    } finally {
      await task.destroy();
    }
  };
}

// Keep one tool response within a small part of the open model's context.
const MAX_PDF_TEXT_BYTES = 16 * 1024;
const encoder = new TextEncoder();
const NO_TEXT = "[No extractable text on this page. Use a PDF-capable model to read scanned pages.]";

async function boundedPageText(page: import("pdfjs-dist").PDFPageProxy, budget: number): Promise<string | null> {
  let text = "";
  let bytes = 0;
  function append(chunk: import("pdfjs-dist/types/src/display/api").TextContent) {
    for (const item of chunk.items) {
      if (!("str" in item)) continue;
      const part = item.str + (item.hasEOL ? "\n" : "");
      bytes += encoder.encode(part).length;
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
  return encoder.encode(content).length <= budget ? content : null;
}

async function renderToolPage(doc: import("pdfjs-dist").PDFDocumentProxy, page: import("pdfjs-dist").PDFPageProxy) {
  const raw = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2, 2000 / Math.max(raw.width, raw.height)) });
  type Surface = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
  const factory = doc.canvasFactory as { create(width: number, height: number): Surface; destroy(surface: Surface): void };
  const surface = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    await page.render({ canvas: null, canvasContext: surface.context, viewport }).promise;
    const url = surface.canvas.toDataURL("image/jpeg", 0.88);
    if (!url.startsWith("data:image/jpeg;base64,")) throw new Error("Could not encode the PDF page image.");
    return url.slice("data:image/jpeg;base64,".length);
  } finally {
    factory.destroy(surface);
  }
}

/** Read bounded, labelled text directly from the source PDF. The offset is
 * used only when the caller already has an excerpt of the original. */
export function createPdfToolTextReader(load: LoadPdfjs) {
  return async (bytes: Uint8Array, fileName: string, start: number, end: number, pageOffset = 0, mode: "textOnly" | "auto" | "image" = "textOnly") => {
    const { pdfjs, options } = await load();
    const task = pdfjs.getDocument({ ...options, data: Uint8Array.from(bytes) });
    try {
      const doc = await task.promise;
      const { from, to } = resolvePdfPageRange(start, end, doc.numPages, fileName);
      const requestedEndPage = to + pageOffset;
      function continuation(last: number) {
        return last < requestedEndPage ? { truncated: true, nextPage: last + 1, requestedEndPage } : {};
      }
      let content = "";
      let remaining = MAX_PDF_TEXT_BYTES;
      for (let i = from; i <= to; i++) {
        const number = i + pageOffset;
        const label = `${i > from ? "\n\n" : ""}[Page ${number}]\n`;
        const page = await doc.getPage(i);
        const text = mode === "image" ? null : await boundedPageText(page, remaining - label.length);
        if (mode === "image" || (mode === "auto" && (text === NO_TEXT || (text === null && !content)))) {
          const base64 = await renderToolPage(doc, page);
          return {
            fileName,
            __mediaData: { fileName: `${fileName} (page ${number}).jpg`, mimeType: "image/jpeg", base64 },
            pdfText: { fileName, content: content + label + "[Read this page from the supplied image.]", ...continuation(number) },
          };
        }
        page.cleanup();
        if (text === null) {
          if (!content) return { fileName, error: `Page ${number} alone exceeds the text budget. Use a PDF-capable model to read this page.` };
          return { fileName, content, ...continuation(number - 1) };
        }
        content += label + text;
        remaining -= label.length + encoder.encode(text).length;
      }
      return { fileName, content };
    } finally {
      await task.destroy();
    }
  };
}
