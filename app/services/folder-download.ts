import { collectFilesWithPaths } from "~/utils/tree-helpers";
import { base64ToBytes } from "~/utils/media-utils";
import { activeProjectMountParam, getStoredFile, type CachedTreeNode } from "./indexeddb-cache";
import { canDownloadCachedFile } from "./file-download-cache";
import { createDriveDownloader, downloadBlob, pickDownloadTarget } from "./drive-download";

/** Write one entry at a time. Unknown-size response streams require ZIP64
 * support, since one Drive file can exceed the classic ZIP 4 GiB boundary. */
export async function downloadFolderZip(folder: CachedTreeNode): Promise<void> {
  const files = collectFilesWithPaths(folder, "");
  if (!files.length) return;
  const mount = activeProjectMountParam();
  const name = `${folder.name}.zip`;
  const handle = await pickDownloadTarget(name);
  const { ZipWriter, BlobWriter, TextReader, Uint8ArrayReader } = await import("@zip.js/zip.js/lib/zip-native.js");
  const output = handle ? await handle.createWritable() : new BlobWriter("application/zip");
  const zip = new ZipWriter<Blob>(output, { level: 0, useWebWorkers: false });
  const download = createDriveDownloader();
  try {
    for (const { id, fullPath, mimeType } of files) {
      if (mount !== activeProjectMountParam()) throw new Error("Workspace changed during download");
      const path = fullPath.slice(folder.name.length + 1).replaceAll("\\", "/");
      if (path.split("/").some(part => !part || part === ".." || part === ".")) throw new Error("Invalid ZIP entry");
      const cached = await getStoredFile(id);
      if (cached && "pdfBlob" in cached) {
        await zip.add(path, cached.pdfBlob.stream());
        continue;
      }
      if (cached && canDownloadCachedFile(cached, fullPath, mimeType)) {
        const raw = cached.rawContentBase64 ?? (cached.encoding === "base64" ? cached.content : undefined);
        await zip.add(path, raw !== undefined ? new Uint8ArrayReader(base64ToBytes(raw)) : new TextReader(cached.content));
        continue;
      }
      if (id.startsWith("new:")) throw new Error("Draft contents unavailable");
      const response = mount
        ? await fetch(`/api/drive/files?${new URLSearchParams({ action: "raw", fileId: id, mount })}`)
        : await download(id);
      if (!response.ok || !response.body) throw new Error("Download failed");
      await zip.add(path, response.body);
    }
    const blob = await zip.close();
    if (!handle) downloadBlob(blob, name);
  } catch (error) {
    if (output instanceof WritableStream) await output.abort().catch(() => {});
    throw error;
  }
}
