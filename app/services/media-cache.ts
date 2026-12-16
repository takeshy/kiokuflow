import { isLargeFile } from "kiokuflow-sync-core/files";
import { base64ToBytes, getMediaType, guessMimeType } from "~/utils/media-utils";
import { blobContent } from "./binary-cache";
import { fetchDriveFileDirect } from "./drive-download";
import { activeProjectMountParam, getCachedRemoteMeta, getStoredFile, setCachedFile } from "./indexeddb-cache";
import { loadPdfBlob } from "./pdf-cache";

/** Blob URLs need the media type even when Drive returned application/octet-stream. */
function typedBlob(blob: Blob, type: string) {
  return type && type !== blob.type ? blob.slice(0, blob.size, type) : blob;
}

export async function loadMediaBlob(fileId: string, name: string, mime: string | null, signal: AbortSignal) {
  if (getMediaType(name, mime) === "pdf") {
    return typedBlob(await loadPdfBlob(fileId, name, signal), "application/pdf");
  }
  const blob = await readFileBlobLocal(fileId, signal, name);
  return typedBlob(blob, mime || guessMimeType(name));
}

export async function readFileBlobLocal(fileId: string, signal?: AbortSignal, previewName?: string): Promise<Blob> {
  const mount = activeProjectMountParam();
  const cached = await getStoredFile(fileId);
  signal?.throwIfAborted();
  if (cached?.encoding === "blob") return cached.content;
  if (cached?.encoding === "base64") {
    try {
      return new Blob([base64ToBytes(cached.content)]);
    } catch { /* Recover malformed legacy cache entries from the remote file. */ }
  } else if (cached && !previewName) {
    return new Blob([cached.content]);
  }

  const response = mount
    ? await fetch(`/api/drive/files?action=raw&fileId=${encodeURIComponent(fileId)}`, { signal })
    : await fetchDriveFileDirect(fileId, signal);
  if (!response.ok) throw new Error(`File not found: ${fileId}`);
  const blob = await response.blob();
  signal?.throwIfAborted();
  if (isLargeFile(blob.size) || activeProjectMountParam() !== mount) return blob;
  try {
    const meta = (await getCachedRemoteMeta())?.files[fileId];
    if (activeProjectMountParam() !== mount) return blob;
    await setCachedFile({
      fileId, ...blobContent(blob), fileName: meta?.name || previewName,
      contentType: meta?.mimeType || blob.type, md5Checksum: meta?.md5Checksum ?? "",
      modifiedTime: meta?.modifiedTime ?? "", cachedAt: Date.now(), dirty: false,
    });
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("file-cached", { detail: { fileId } }));
  } catch (error) {
    console.warn("Could not cache binary file", error);
  }
  return blob;
}
