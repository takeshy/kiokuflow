import {
  activeProjectMountParam, deleteCachedFile, getLocalSyncMeta, setCachedFile, setLocalSyncMeta,
  type LocalSyncMeta,
} from "./indexeddb-cache";
import { patchLocalSyncMeta } from "./indexeddb-cache-drive";
import { LARGE_FILE_CACHE_THRESHOLD, shouldTreatAsBinaryFile } from "./sync-client-utils";
import { fileToBase64 } from "~/utils/file-bytes";
import type { UploadedFile } from "~/hooks/useFileUpload";

/** Only confirmed uploads belong in the local-first tree. Never encode large
 * files, including text files, and evict any earlier bytes on replacement. */
export async function recordUploads(
  uploads: { file: File; uploaded: UploadedFile }[],
  mount: string | null,
): Promise<void> {
  if (!uploads.length || mount !== activeProjectMountParam()) return;
  const entries: LocalSyncMeta["files"] = {};
  for (const { file, uploaded } of uploads) {
    if (mount !== activeProjectMountParam()) return;
    const { id, name, md5Checksum = "", modifiedTime = "" } = uploaded;
    entries[id] = { name, md5Checksum, modifiedTime, size: String(file.size) };
    if (file.size > LARGE_FILE_CACHE_THRESHOLD) {
      await deleteCachedFile(id);
      continue;
    }
    const binary = shouldTreatAsBinaryFile(name, uploaded.mimeType);
    const base64 = await fileToBase64(file);
    const content = binary ? base64 : await file.text();
    if (mount !== activeProjectMountParam()) return;
    await setCachedFile({
      fileId: id, content, md5Checksum, modifiedTime, cachedAt: Date.now(), fileName: name,
      ...(binary ? { encoding: "base64" as const } : { rawContentBase64: base64 }),
    });
    window.dispatchEvent(new CustomEvent("file-cached", { detail: { fileId: id } }));
  }
  if (!mount) {
    await patchLocalSyncMeta(meta => {
      Object.assign(meta.files, entries);
      return true;
    });
  } else {
    const meta = await getLocalSyncMeta();
    if (!meta || mount !== activeProjectMountParam()) return;
    Object.assign(meta.files, entries);
    meta.lastUpdatedAt = new Date().toISOString();
    await setLocalSyncMeta(meta);
  }
}
