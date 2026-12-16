import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getDocument, GlobalWorkerOptions, version } from "pdfjs-dist";
import { activeProjectMountParam, getStoredFile } from "~/services/indexeddb-cache";
import { PdfReadingPosition } from "./pdfReadingPosition";
import { PdfPageWindow } from "./pdfPageWindow";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useI18n } from "~/i18n/context";

// Module-scope side effect: consumers must import this component lazily
// (React.lazy) so pdfjs-dist never runs in the server bundle.
GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfViewerHandle {
  scrollToPage: (page: number) => Promise<HTMLElement | null>;
  getTextLayer: (page: number) => HTMLElement | null;
  getScrollContainer: () => HTMLElement | null;
  getPageCount: () => number;
  getCurrentPage: () => number;
}

// pdf.js based viewer: canvas rendering plus a text layer per page so quotes
// can be selected, searched, and highlighted (ported from mdwys).
const PdfViewer = forwardRef<PdfViewerHandle, {
  fileId: string;
  data: Uint8Array | null;
  title: string;
  scalePercent?: number;
  onTextLayerRendered?: (page: number, root: HTMLElement) => void;
  onCurrentPageChange?: (page: number) => void;
}>(function PdfViewer({ fileId, data, title, scalePercent = 100, onTextLayerRendered, onCurrentPageChange }, ref) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pagesRef = useRef<PdfPageWindow | null>(null);
  const readyRef = useRef<Promise<PdfPageWindow | null> | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [error, setError] = useState(false);

  const onTextLayerRenderedRef = useRef(onTextLayerRendered);
  onTextLayerRenderedRef.current = onTextLayerRendered;
  const onCurrentPageChangeRef = useRef(onCurrentPageChange);
  onCurrentPageChangeRef.current = onCurrentPageChange;
  const scalePercentRef = useRef(scalePercent);
  scalePercentRef.current = scalePercent;

  useEffect(() => {
    const container = containerRef.current;
    setError(false);
    setPageCount(0);
    setCurrentPage(1);
    if (!data || !container) return;

    let cancelled = false;
    let task: ReturnType<typeof getDocument> | undefined;
    async function load(bytes: Uint8Array, root: HTMLElement) {
      // Let Strict Mode dispose its probe before transferring data to a worker.
      await Promise.resolve();
      if (cancelled) return null;
      try {
        const assetBase = `${import.meta.env.BASE_URL}pdfjs/${version}/`;
        task = getDocument({
          data: bytes.slice(), // The worker takes ownership of its input buffer.
          cMapUrl: `${assetBase}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${assetBase}standard_fonts/`,
          wasmUrl: `${assetBase}wasm/`,
        });
        const doc = await task.promise;
        if (cancelled) return null;
        const mount = activeProjectMountParam();
        const [firstPage, cached] = await Promise.all([doc.getPage(1), getStoredFile(fileId)]);
        if (cancelled) return null;
        const reading = cached?.encoding === "blob" && cached.content.size === bytes.byteLength
          ? new PdfReadingPosition(mount, fileId, JSON.stringify([doc.fingerprints, bytes.byteLength]))
          : undefined;
        const pages = new PdfPageWindow(
          root, doc, firstPage.getViewport({ scale: 1 }), scalePercentRef.current,
          (page, layer) => onTextLayerRenderedRef.current?.(page, layer),
          page => {
            setCurrentPage(page);
            onCurrentPageChangeRef.current?.(page);
          },
          reading,
        );
        pagesRef.current = pages;
        setPageCount(doc.numPages);
        return pages;
      } catch (error) {
        if (!cancelled) {
          console.warn("Could not load PDF.", error);
          setError(true);
        }
        return null;
      }
    }
    readyRef.current = load(data, container);
    return () => {
      cancelled = true;
      readyRef.current = null;
      pagesRef.current?.destroy();
      pagesRef.current = null;
      void task?.destroy().catch(() => undefined);
    };
  }, [data, fileId]);

  useEffect(() => { pagesRef.current?.setZoom(scalePercent); }, [scalePercent]);

  const scrollToPage = useCallback(async (page: number) => {
    const pages = pagesRef.current ?? await readyRef.current;
    return pages?.goTo(page) ?? null;
  }, []);

  useImperativeHandle(ref, () => ({
    scrollToPage,
    getTextLayer: page => pagesRef.current?.getTextLayer(page) ?? null,
    getScrollContainer: () => containerRef.current,
    getPageCount: () => pagesRef.current?.pageCount ?? 0,
    getCurrentPage: () => pagesRef.current?.currentPage ?? 1,
  }), [scrollToPage]);

  return (
    <div className="group relative flex h-full min-h-0 flex-col bg-gray-100 dark:bg-gray-900" aria-label={title}>
      {error && (
        <div className="flex flex-1 items-center justify-center p-4 text-sm text-gray-500 dark:text-gray-400">{t("pdf.openFailed")}</div>
      )}
      <div
        ref={containerRef}
        className="pdf-viewer-pages"
        hidden={error}
      />
      {pageCount > 0 && (
        <div className="absolute top-2 left-1/2 z-[5] flex -translate-x-1/2 items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2 py-0.5 text-xs text-gray-700 opacity-50 transition-opacity group-hover:opacity-100 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200">
          <button
            type="button"
            className="inline-flex cursor-pointer rounded p-0.5 hover:bg-gray-100 disabled:cursor-default disabled:opacity-35 dark:hover:bg-gray-700"
            onClick={() => scrollToPage(Math.max(1, (pagesRef.current?.currentPage ?? 1) - 1))}
            disabled={currentPage <= 1}
            title={t("pdf.prevPage")}
          >
            <ChevronLeft size={14} />
          </button>
          <span>{currentPage} / {pageCount}</span>
          <button
            type="button"
            className="inline-flex cursor-pointer rounded p-0.5 hover:bg-gray-100 disabled:cursor-default disabled:opacity-35 dark:hover:bg-gray-700"
            onClick={() => scrollToPage(Math.min(pageCount, (pagesRef.current?.currentPage ?? 1) + 1))}
            disabled={currentPage >= pageCount}
            title={t("pdf.nextPage")}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
});

export default PdfViewer;
