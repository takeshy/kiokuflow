// Loads a binary document (pdf/epub/image) local-first as raw bytes:
// PDFs share the IDE viewer's cache. Other formats use the sync limit.

import { useEffect, useState } from "react";
import { loadPdfForView } from "~/services/pdf-cache";
import { readFileBinaryLocal } from "~/services/drive-local";
import { activeProjectMountParam, getCachedRemoteMeta } from "~/services/indexeddb-cache";
import { fetchDriveFileDirect } from "~/services/drive-download";
import { isLargeFile } from "~/services/sync-client-utils";
import { base64ToBytes } from "~/utils/media-utils";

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
        const meta = await getCachedRemoteMeta();
        if (isLargeFile(meta?.files[fileId]?.size)) {
          // Too large for the IndexedDB cache (mirrors sync behavior) — stream
          // directly without caching.
          const res = activeProjectMountParam()
            ? await fetch(`/api/drive/files?action=raw&fileId=${encodeURIComponent(fileId)}`, { signal: abortController.signal })
            : await fetchDriveFileDirect(fileId, abortController.signal);
          if (!res.ok) throw new Error(`raw fetch failed: ${res.status}`);
          const buf = await res.arrayBuffer();
          if (!cancelled) setBytes(new Uint8Array(buf));
        } else {
          const b64 = await readFileBinaryLocal(fileId);
          if (!cancelled) setBytes(base64ToBytes(b64));
        }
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
