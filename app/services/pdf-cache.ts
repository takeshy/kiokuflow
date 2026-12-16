import { isLargeFile, LARGE_FILE_CACHE_THRESHOLD, shouldTreatAsBinaryFile } from "kiokuflow-sync-core/files";
import { base64ToBytes, getMediaType, hasPdfHeader } from "~/utils/media-utils";
import { blobContent } from "./binary-cache";
import { fetchDriveFileDirect } from "./drive-download";
import { activeProjectMountParam, deleteCachedFile, getStoredFile, getCachedRemoteMeta, setCachedFile } from "./indexeddb-cache";
import * as drive from "./indexeddb-cache-drive";
import type { FileSyncMeta } from "./sync-diff";

const DESKTOP_PDF_LIMIT = 200 * 1024 ** 2;

export function pdfCacheLimit(mobile: boolean) {
  return mobile ? LARGE_FILE_CACHE_THRESHOLD : DESKTOP_PDF_LIMIT;
}

type RemoteFile = Partial<FileSyncMeta>;

// Keep large downloads out of the batched Base64 JSON response. PDFs without
// size metadata also need an actual byte count before we can cache them.
export function manualCacheRoute(file: RemoteFile | undefined, mobile: boolean) {
  if (getMediaType(file?.name ?? null, file?.mimeType ?? null) === "pdf") {
    if (mobile || Number(file?.size) > DESKTOP_PDF_LIMIT) return "skip";
    if (!Number(file?.size) || isLargeFile(file?.size)) return "pdf";
  }
  if (mobile && shouldTreatAsBinaryFile(file?.name, file?.mimeType)) return "skip";
  return isLargeFile(file?.size) ? "skip" : "batch";
}

async function pdfChecksum(blob: Blob): Promise<string> {
  if (typeof Worker === "undefined") {
    const { md5Hash } = await import("kiokuflow-sync-core/hash");
    return md5Hash(new Uint8Array(await blob.arrayBuffer()));
  }
  const worker = new Worker(new URL("./pdf-checksum.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<string>((resolve, reject) => {
      worker.onmessage = event => event.data ? resolve(event.data) : reject(new Error("PDF checksum failed"));
      worker.onerror = () => reject(new Error("PDF checksum failed"));
      worker.postMessage(blob);
    });
  } finally {
    worker.terminate();
  }
}

export class InvalidPdfError extends Error {}

async function savePdf(fileId: string, name: string, blob: Blob, mount: string | null) {
  if (mount !== activeProjectMountParam()) return;
  const meta = (await getCachedRemoteMeta())?.files[fileId];
  const record = {
    fileId, fileName: meta?.name || name, modifiedTime: meta?.modifiedTime ?? "", cachedAt: Date.now(),
  };
  const previewOnly = !mount && isLargeFile(blob.size);
  const md5Checksum = previewOnly ? await pdfChecksum(blob) : meta?.md5Checksum ?? "";
  if (mount !== activeProjectMountParam()) return;
  await setCachedFile({
    ...record, ...blobContent(blob), md5Checksum, previewOnly, dirty: false, contentType: "application/pdf",
  });
  window.dispatchEvent(new CustomEvent("file-cached", { detail: { fileId } }));
}

async function validPdf(blob: Blob) {
  return hasPdfHeader(new Uint8Array(await blob.slice(0, 1029).arrayBuffer()));
}

export async function cacheDrivePdf(fileId: string, name: string, response: Response) {
  if (Number(response.headers.get("Content-Length")) > DESKTOP_PDF_LIMIT) {
    await response.body?.cancel();
    return;
  }
  const blob = await response.blob();
  if (blob.size > DESKTOP_PDF_LIMIT) return;
  if (!await validPdf(blob)) throw new InvalidPdfError(name);
  await savePdf(fileId, name, blob, null);
}

// Both the IDE and dashboard must check the cache before attempting a network
// request, including when the PDF is larger than the sync download threshold.
export async function loadPdfForView(fileId: string, name: string, signal: AbortSignal): Promise<Uint8Array> {
  const blob = await loadPdfBlob(fileId, name, signal);
  return new Uint8Array(await blob.arrayBuffer());
}

export async function loadPdfBlob(fileId: string, name: string, signal: AbortSignal): Promise<Blob> {
  const mount = activeProjectMountParam();
  const cached = await getStoredFile(fileId);
  signal.throwIfAborted();
  if (cached?.encoding) {
    try {
      const blob = cached.encoding === "blob" ? cached.content : new Blob([base64ToBytes(cached.content)]);
      if (await validPdf(blob)) return blob;
    } catch {
      // A broken cache entry can be recovered by downloading again.
    }
    if (mount === activeProjectMountParam()) await deleteCachedFile(fileId);
  }

  const response = mount
    ? await fetch(`/api/drive/files?action=raw&fileId=${encodeURIComponent(fileId)}`, { signal })
    : await fetchDriveFileDirect(fileId, signal);
  if (!response.ok) throw new Error(`PDF download failed (${response.status})`);
  const blob = await response.blob();
  signal.throwIfAborted();
  if (!await validPdf(blob)) throw new InvalidPdfError(name);
  if (blob.size <= pdfCacheLimit(window.matchMedia("(max-width: 768px)").matches)) {
    // A full browser cache must not prevent viewing the downloaded document.
    try {
      await savePdf(fileId, name, blob, mount);
    } catch (error) {
      console.warn("Could not cache PDF", error);
    }
  }
  return blob;
}

export async function retainLargePdf(fileId: string, remote: RemoteFile, mobile: boolean) {
  if (manualCacheRoute(remote, mobile) !== "pdf" || !remote.md5Checksum) return false;
  const cached = await drive.getStoredFile(fileId);
  if (!cached?.previewOnly || cached.md5Checksum !== remote.md5Checksum) return false;
  if (remote.name && cached.fileName !== remote.name) await drive.renameCachedFile(fileId, remote.name);
  return true;
}
