export interface PdfPosition {
  page: number;
  offset: number;
}

/** Keep the reading point local. Saving it must never rewrite the PDF or
 * make it a pending edit. Different views of the same file share one key. */
export class PdfReadingPosition {
  private readonly key: string;
  private pending?: PdfPosition;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(mount: string | null, fileId: string, private fingerprint: string) {
    this.key = "kiokuflow:pdf-position:" + JSON.stringify([mount, fileId]);
  }

  restore(pageCount: number): PdfPosition | undefined {
    try {
      const saved = JSON.parse(localStorage.getItem(this.key) ?? "null");
      if (saved?.fingerprint !== this.fingerprint) return;
      const { page, offset } = saved;
      if (!Number.isInteger(page) || page < 1 || page > pageCount) return;
      if (!Number.isFinite(offset) || offset < 0 || offset > 1) return;
      return { page, offset };
    } catch { /* Storage can be disabled or contain an incomplete entry. */ }
  }

  record(position: PdfPosition) {
    this.pending = position;
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush, 250);
  }

  flush = () => {
    clearTimeout(this.timer);
    if (!this.pending) return;
    try {
      localStorage.setItem(this.key, JSON.stringify({ ...this.pending, fingerprint: this.fingerprint }));
    } catch { /* Storage quotas should not affect reading. */ }
    this.pending = undefined;
  };
}
