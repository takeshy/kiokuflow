/**
 * Local tools already wrote the cache. Server tools report committed files
 * that need to be added to the local tree indexes before refreshing the UI.
 *
 * IMPORTANT: We must NOT dispatch "sync-complete" for locally-created files.
 * "sync-complete" triggers fetchAndCacheTree() which fetches the tree from
 * the server and overwrites CachedRemoteMeta — erasing the local-only
 * "new:xxx" entries added by writeFileLocal().  Instead we dispatch
 * "tree-meta-updated" which rebuilds the tree from the current local
 * CachedRemoteMeta (preserving local-only entries).
 */
import type { DriveEvent } from "~/engine/local-executor";
import { mimeTypeFromFileName } from "~/services/drive-local";
import { activeProjectMountKey } from "~/services/indexeddb-cache";
import { registerCreatedDriveFile } from "~/services/indexeddb-cache-drive";

export async function processDriveEvent(event: DriveEvent): Promise<void> {
  if (event.type === "created" && event.driveRootFolderId) {
    if (activeProjectMountKey()) return;
    const registered = await registerCreatedDriveFile(event.driveRootFolderId, event.fileId, {
      name: event.fileName,
      mimeType: mimeTypeFromFileName(event.fileName),
      md5Checksum: event.md5Checksum ?? "",
      modifiedTime: event.modifiedTime ?? "",
    });
    if (!registered) return;
  }
  switch (event.type) {
    case "updated": {
      const { fileId, content } = event;
      if (content != null) {
        window.dispatchEvent(
          new CustomEvent("file-modified", { detail: { fileId } })
        );
        window.dispatchEvent(
          new CustomEvent("file-restored", { detail: { fileId, content } })
        );
      } else {
        dispatchTreeRefreshFromLocalMeta();
      }
      break;
    }
    case "created":
    case "deleted":
    case "renamed":
      // Rebuild tree from local CachedRemoteMeta (not server) so local-only
      // files appear immediately.
      dispatchTreeRefreshFromLocalMeta(event.type === "created" ? event.fileId : undefined);
      // Notify sync counter so push count updates
      window.dispatchEvent(
        new CustomEvent("file-modified", { detail: { fileId: event.fileId } })
      );
      break;
  }
}

// Only pass the ID — the handler re-reads CachedRemoteMeta fresh.
// Passing a meta snapshot here would race with concurrent writers (especially
// usePendingFileMigration, which deletes the `new:` entry after creating the
// real Drive file): a queued handler carrying a pre-migration snapshot could
// clobber the post-migration meta and resurrect the stale `new:` entry, which
// a subsequent fetchAndCacheTree then preserves alongside the real ID —
// producing two tree nodes with the same filename.
function dispatchTreeRefreshFromLocalMeta(createdFileId?: string): void {
  window.dispatchEvent(new CustomEvent("tree-meta-updated", {
    detail: createdFileId ? { createdFileId } : null,
  }));
}
