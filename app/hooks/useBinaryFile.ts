// Loads a binary document (pdf/epub/image) local-first as raw bytes:
// PDFs share the IDE viewer's cache. Other formats use the sync limit.

import { useEffect, useState } from "react";
import { loadPdfForView } from "~/services/pdf-cache";
import { readFileBlobLocal } from "~/services/media-cache";

export function useBinaryFile(fileId: string | null, enabled: boolean, loadErrorLabel: string, pdfPath?: string) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setBytes(null);
    setError("");
    if (!fileId || !enabled) return;
    let cancelled = false;
    const abortController = new AbortController();
    setLoading(true);
    (async () => {
      try {
        if (pdfPath) {
          const data = await loadPdfForView(fileId, pdfPath, abortController.signal);
          if (!cancelled) setBytes(data);
          return;
        }
        const blob = await readFileBlobLocal(fileId, abortController.signal);
        const buf = await blob.arrayBuffer();
        if (!cancelled) setBytes(new Uint8Array(buf));
      } catch (loadError) {
        if (cancelled) return;
        console.error(loadError);
        setError(loadErrorLabel);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      abortController.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId, enabled, pdfPath]);

  return { bytes, error, loading };
}
