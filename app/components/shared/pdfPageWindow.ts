import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { OPS, TextLayer } from "pdfjs-dist";
import { alignPdfText, createTextMeasure, fitTextWidths, needsGlyphWidths } from "./pdfTextLayout";
import { PdfPageLayout } from "./pdfPageLayout";
import type { PdfPosition, PdfReadingPosition } from "./pdfReadingPosition";

interface Slot {
  wrapper: HTMLDivElement;
  canvas: HTMLCanvasElement;
  page?: PDFPageProxy;
  renderTask?: RenderTask;
  text?: TextLayer;
  layer?: HTMLDivElement;
  started: boolean;
  ready: Promise<void>;
  finish: () => void;
}

// Matches .pdf-viewer-pages padding in app.css.
const PADDING = 12;
const READING_POINT = 8;

export class PdfPageWindow {
  private readonly slots = new Map<number, Slot>();
  private readonly track = document.createElement("div");
  private readonly layout: PdfPageLayout;
  private readonly resize: ResizeObserver;
  private widest: number;
  private scale = 1;
  private frame = 0;
  private drawing = false;
  private closed = false;
  private current = 1;
  private navigation = 0;
  private initialPosition?: PdfPosition;

  constructor(
    private container: HTMLElement,
    private doc: PDFDocumentProxy,
    private base: { width: number; height: number },
    private zoom: number,
    private rendered: (page: number, layer: HTMLElement) => void,
    private pageChanged: (page: number) => void,
    private reading?: PdfReadingPosition,
  ) {
    this.initialPosition = reading?.restore(doc.numPages);
    this.widest = base.width;
    this.scale = this.fitScale();
    this.layout = new PdfPageLayout(doc.numPages, base.height / base.width, base.width * this.scale);
    this.track.className = "pdf-page-track";
    container.append(this.track);
    this.positionPages();
    this.resize = new ResizeObserver(this.schedule);
    this.resize.observe(container);
    container.addEventListener("scroll", this.onScroll, { passive: true });
    if (reading) {
      window.addEventListener("pagehide", reading.flush);
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.schedule();
  }

  private fitScale() {
    return (this.container.clientWidth > 32
      ? Math.max(0.25, (this.container.clientWidth - 32) / this.base.width)
      : 1) * this.zoom / 100;
  }

  private position(): PdfPosition {
    const y = this.container.scrollTop + READING_POINT - PADDING;
    const page = this.layout.pageAt(y);
    return { page, offset: Math.max(0, Math.min(1, (y - this.layout.top(page)) / this.layout.height(page))) };
  }

  private scrollTopFor({ page, offset }: PdfPosition) {
    // WebViews may round scrollTop to a whole pixel. At a fractional page
    // boundary rounding down would report the preceding page after a jump.
    const top = this.layout.top(page) + this.layout.height(page) * offset + PADDING - READING_POINT;
    return Math.max(0, Math.ceil(top));
  }

  setZoom(zoom: number) {
    this.zoom = zoom;
    this.update();
  }

  getTextLayer(page: number) {
    return this.slots.get(page)?.layer ?? null;
  }

  get currentPage() {
    return this.current;
  }

  get pageCount() {
    return this.layout.count;
  }

  async goTo(page: number) {
    if (!Number.isInteger(page) || page < 1 || page > this.pageCount || this.closed) return null;
    const navigation = ++this.navigation;
    // Explicit navigation (including a memo link) takes precedence over resume.
    this.initialPosition = undefined;
    this.container.scrollTop = this.scrollTopFor({ page, offset: 0 });
    this.update();
    this.recordPosition();
    // A resize can replace the slot while its text is rendering.
    let slot = this.slots.get(page);
    while (slot) {
      await slot.ready;
      if (this.closed || navigation !== this.navigation) return null;
      if (slot === this.slots.get(page)) return slot.layer ?? null;
      slot = this.slots.get(page);
    }
    return null;
  }

  private positionPages() {
    this.track.style.height = `${this.layout.top(this.layout.count + 1) - PADDING}px`;
    // A short last page must still be able to reach the reading point.
    // 100% is the scroll container's height inside its two padding edges.
    if (this.layout.count > 1) {
      this.track.style.minHeight = `calc(100% + ${this.scrollTopFor({ page: this.layout.count, offset: 0 })}px)`;
    }
    this.track.style.width = `${Math.ceil(this.widest * this.scale)}px`;
    for (const [number, slot] of this.slots) {
      slot.wrapper.style.top = `${this.layout.top(number)}px`;
      slot.wrapper.style.height = `${this.layout.height(number)}px`;
    }
  }

  private release(slot: Slot, number: number) {
    this.slots.delete(number);
    slot.renderTask?.cancel();
    slot.text?.cancel();
    slot.wrapper.remove();
    slot.canvas.width = slot.canvas.height = 0;
    slot.page?.cleanup();
    slot.finish();
  }

  private recordPosition() {
    if (!this.reading || this.initialPosition || !this.container.clientHeight || !this.container.clientWidth) return;
    this.reading.record(this.position());
  }

  private onScroll = () => {
    this.recordPosition();
    this.schedule();
  };

  private onVisibilityChange = () => {
    if (document.hidden) this.reading?.flush();
  };

  private schedule = () => {
    if (this.frame || this.closed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  };

  private update() {
    if (!this.container.clientHeight || !this.container.clientWidth || this.closed) return;
    const scale = this.fitScale();
    if (scale !== this.scale) {
      const position = this.position();
      this.slots.forEach((slot, page) => this.release(slot, page));
      this.scale = scale;
      this.layout.width = this.base.width * scale;
      this.positionPages();
      this.container.scrollTop = this.scrollTopFor(position);
    }

    // A dashboard can mount hidden. Restore once its dimensions are known,
    // before deciding which pages to render.
    if (this.initialPosition) {
      this.container.scrollTop = this.scrollTopFor(this.initialPosition);
      this.initialPosition = undefined;
    }

    const y = this.container.scrollTop - PADDING;
    const current = this.position().page;
    const first = Math.max(1, this.layout.pageAt(y) - 1);
    const last = Math.min(this.doc.numPages, this.layout.pageAt(y + this.container.clientHeight) + 1);
    for (const [number, slot] of this.slots) {
      if (number < first || number > last) this.release(slot, number);
    }
    for (let number = first; number <= last; number++) {
      if (this.slots.has(number)) continue;
      const wrapper = document.createElement("div");
      wrapper.className = "pdf-page";
      wrapper.dataset.pdfPage = String(number);
      wrapper.style.top = `${this.layout.top(number)}px`;
      wrapper.style.width = `${this.layout.width}px`;
      wrapper.style.height = `${this.layout.height(number)}px`;
      const canvas = document.createElement("canvas");
      wrapper.append(canvas);
      const next = Array.from(this.track.children).find(el => Number((el as HTMLElement).dataset.pdfPage) > number);
      this.track.insertBefore(wrapper, next ?? null);
      let finish!: () => void;
      const ready = new Promise<void>(resolve => { finish = resolve; });
      this.slots.set(number, { wrapper, canvas, started: false, ready, finish });
    }
    if (this.current !== current) {
      this.current = current;
      this.pageChanged(current);
    }
    void this.drain();
  }

  private async drain() {
    if (this.drawing) return;
    this.drawing = true;
    while (!this.closed) {
      const next = Array.from(this.slots).filter(([, slot]) => !slot.started)
        .sort(([a], [b]) => Math.abs(a - this.current) - Math.abs(b - this.current))[0];
      if (!next) break;
      const [number, slot] = next;
      slot.started = true;
      try {
        await this.draw(number, slot);
      } catch (error) {
        if (this.slots.get(number) === slot) console.warn(`Could not render PDF page ${number}.`, error);
      } finally {
        slot.finish();
      }
    }
    this.drawing = false;
  }

  private async draw(number: number, slot: Slot) {
    const page = await this.doc.getPage(number);
    if (this.slots.get(number) !== slot) return;
    slot.page = page;
    const size = page.getViewport({ scale: 1 });
    const position = this.position();
    const resized = this.layout.measure(number, size.height / this.base.width);
    if (resized || size.width > this.widest) {
      this.widest = Math.max(this.widest, size.width);
      this.positionPages();
      this.container.scrollTop = this.scrollTopFor(position);
      this.schedule();
    }
    const viewport = page.getViewport({ scale: this.scale });
    slot.wrapper.style.width = `${viewport.width}px`;
    slot.wrapper.style.setProperty("--scale-factor", String(viewport.scale));
    slot.wrapper.style.setProperty("--total-scale-factor", String(viewport.scale * viewport.userUnit));
    const dpr = Math.min(devicePixelRatio || 1, 3, Math.sqrt(4194304 / (viewport.width * viewport.height)),
      8192 / Math.max(viewport.width, viewport.height));
    slot.canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    slot.canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    const sx = slot.canvas.width / viewport.width;
    const sy = slot.canvas.height / viewport.height;
    slot.renderTask = page.render({
      canvas: slot.canvas, viewport,
      transform: [sx, 0, 0, sy, 0, 0],
    });
    await slot.renderTask.promise;
    if (this.slots.get(number) !== slot) return;
    const layer = document.createElement("div");
    layer.className = "textLayer";
    let content = await page.getTextContent();
    if (this.slots.get(number) !== slot) return;
    if (needsGlyphWidths(content)) {
      const ops = await page.getOperatorList().catch(() => null);
      if (this.slots.get(number) !== slot) return;
      const ctx = document.createElement("canvas").getContext("2d");
      if (ops && ctx) content = alignPdfText(content, ops, OPS.showText, createTextMeasure(ctx));
    }
    slot.text = new TextLayer({ textContentSource: content, container: layer, viewport });
    // TextLayer rounds down to whole CSS pixels, but the canvas fills the
    // fractional viewport. Match it before applying the page rotation.
    const sideways = viewport.rotation % 180 !== 0;
    layer.style.width = `${sideways ? viewport.height : viewport.width}px`;
    layer.style.height = `${sideways ? viewport.width : viewport.height}px`;
    await slot.text.render();
    if (this.slots.get(number) !== slot) return;
    slot.layer = layer;
    slot.wrapper.append(layer);
    const minSize = Number(layer.style.getPropertyValue("--min-font-size")) || 1;
    fitTextWidths(content, slot.text.textDivs, viewport.scale * viewport.userUnit * minSize);
    this.rendered(number, layer);
  }

  destroy() {
    this.closed = true;
    this.resize.disconnect();
    this.container.removeEventListener("scroll", this.onScroll);
    if (this.reading) {
      window.removeEventListener("pagehide", this.reading.flush);
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
      this.reading.flush();
    }
    cancelAnimationFrame(this.frame);
    this.slots.forEach((slot, number) => this.release(slot, number));
    this.track.remove();
  }
}
