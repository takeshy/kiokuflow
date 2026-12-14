import { preparePushContent } from "./edit-history-local";
import { readSyncFiles } from "./indexeddb-cache-drive";
import { isSyncExcludedPath } from "./sync-client-utils";
import type { SyncMeta } from "./sync-diff";

type Upload = {
  fileId: string;
  content: string;
  fileName: string;
  encoding?: "base64";
  historyDiff?: { diff: string; stats: { additions: number; deletions: number } };
};

export async function preparePushBatch(
  modifiedIds: Set<string>,
  cachedFiles: SyncMeta["files"] | undefined,
  remoteFiles: SyncMeta["files"] | undefined,
) {
  const filesToPush: Upload[] = [];
  const reverted: Array<{ fileId: string; content: string }> = [];
  // Reduce each record while reading it. Neither the request nor completion
  // needs to retain the cached object or the history used to generate its diff.
  const prepared = await readSyncFiles(
    [...modifiedIds].filter(id => !id.startsWith("new:")),
    (cached, history) => {
      const { fileId, content, encoding } = cached;
      const fileName = cached.fileName ?? cachedFiles?.[fileId]?.name ?? remoteFiles?.[fileId]?.name ?? fileId;
      if (isSyncExcludedPath(fileName)) return null;
      const result = preparePushContent(cached, history);
      if (result.reverted) return { fileId, content };
      return { fileId, content, fileName, encoding, historyDiff: result.historyDiff };
    }, true,
  );
  for (const item of prepared.values()) {
    if (!item) continue;
    if (item.fileName !== undefined) filesToPush.push(item);
    else reverted.push(item);
  }
  return { filesToPush, reverted };
}

export async function uploadPushBatch(
  files: Upload[], deleteFileIds: string[], remoteMeta: SyncMeta | null,
  compactPush: boolean, signal: AbortSignal,
) {
  // A server rolled back after preflight must reject the new action. Never
  // retry a write as a legacy Push without the full preflight snapshot.
  if (!remoteMeta?.files) throw new Error("Missing Push preflight snapshot");
  const targets = [...files.map(file => file.fileId), ...deleteFileIds];
  const snapshot = compactPush
    ? { action: "pushFilesCompact", expectedFiles: Object.fromEntries(targets.map(id => [id, remoteMeta.files[id]])) }
    : { action: "pushFiles", remoteMeta };
  const response = await fetch("/api/sync", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...snapshot, files, deleteFileIds }),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    const message = typeof details?.error === "string" ? details.error : "Failed to push files";
    throw new Error(`${message} (HTTP ${response.status})`);
  }
  return response.json();
}
