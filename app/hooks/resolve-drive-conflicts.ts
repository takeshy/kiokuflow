import { md5HashString } from "kiokuflow-sync-core/hash";
import {
  commitConflictResolutions, deleteLocalConflictBackup, getCachedFile, getCachedRemoteMeta,
  pendingConflictBackups, saveLocalConflictBackup,
  type CachedFile, type ResolvedCacheChange,
} from "~/services/indexeddb-cache-drive";
import { awaitPendingCacheSaves } from "~/services/cache-save-queue";
import {
  MAX_RESOLUTIONS, type ConflictChoice, type ResolutionRequest, type ResolutionResponse,
} from "~/services/conflict-resolution";
import { updateCachedRemoteMetaFromSyncMeta } from "./sync-utils";

// Bound both upload and backup/download payloads. A single large file still
// goes through on its own, as it did with single-file resolution.
const TARGET_BATCH_BYTES = 8 * 1024 * 1024;

const checkingHistory = new Set<string>();

async function confirmHistory(jobId: string, backups: Map<string, string>): Promise<void> {
  if (!backups.size || checkingHistory.has(jobId)) return;
  checkingHistory.add(jobId);
  try {
    const response = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resolveHistory", jobId }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) return;
    const data = await response.json();
    if (data.jobId !== jobId || !Array.isArray(data.savedFileIds)) return;
    const saved = new Set(data.savedFileIds);
    const removed: string[] = [];
    for (const [fileId, backupId] of backups) {
      if (!saved.has(fileId)) continue;
      await deleteLocalConflictBackup(backupId);
      removed.push(backupId);
    }
    if (removed.length) {
      window.dispatchEvent(new CustomEvent("conflict-backups-removed", { detail: removed }));
    }
  } catch {
    // If confirmation is interrupted the backup remains recoverable.
  } finally {
    checkingHistory.delete(jobId);
  }
}

export async function resumeConflictHistory(): Promise<void> {
  try {
    const jobs = await pendingConflictBackups();
    await Promise.all(Array.from(jobs, ([id, backups]) => confirmHistory(id, backups)));
  } catch {
    // Cache access failure should not prevent normal sync.
  }
}

export async function resolveDriveChoices(
  choices: ConflictChoice[], cancelDeletion: boolean, onCommitted: (ids: Set<string>) => void,
): Promise<void> {
  const remote = await getCachedRemoteMeta();
  const pulled: string[] = [];
  let completed = 0;
  let lastMeta: ResolutionResponse["remoteMeta"] = null;
  try {
    for (let index = 0; index < choices.length;) {
      await awaitPendingCacheSaves();
      const items: ResolutionRequest[] = [];
      const mergedIds = new Set<string>();
      const snapshots = new Map<string, CachedFile>();
      let bytes = 0;
      while (index < choices.length && items.length < MAX_RESOLUTIONS) {
        const choice = choices[index];
        const { fileId } = choice;
        const cached = await getCachedFile(fileId);
        const size = (cached?.content.length ?? 0) * 2 + Number(remote?.files[fileId]?.size ?? 0) * 2;
        if (items.length && bytes + size > TARGET_BATCH_BYTES) break;
        index++;
        const { merge } = choice;
        if (merge && (!cached || cached.encoding || choice.choice !== "local" || choice.isEditDelete ||
          cached.fileName !== merge.fileName || cached.content !== merge.local ||
          md5HashString(merge.remote) !== choice.remoteChecksum)) throw new Error("Merge preview is stale");
        if (choice.choice === "local" && !cached) continue;
        if (cached) {
          snapshots.set(fileId, cached);
          if (choice.choice === "remote") {
            await saveLocalConflictBackup({
              fileId, fileName: cached.fileName || fileId, content: cached.content, encoding: cached.encoding,
            });
          }
        }
        if (merge) {
          mergedIds.add(fileId);
          items.push({ fileId, fileName: merge.fileName, choice: "local", remoteChecksum: choice.remoteChecksum,
            localContent: merge.content });
        } else items.push(choice.choice === "local" ? {
          ...choice, fileName: cached?.fileName, localContent: cached?.content, encoding: cached?.encoding,
        } : choice);
        bytes += size;
      }
      if (!items.length) continue;
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resolveBatch", items }),
      });
      if (!res.ok) throw new Error("Failed to resolve conflicts");
      const { results, remoteMeta, historyJobId } = await res.json() as ResolutionResponse;
      // Persist the pre-upload bytes before reporting success, without waiting
      // for Drive history. Failed resolutions and binary backups stay local.
      const temporary = new Map<string, string>();
      for (const { backup, ok, fileId } of results) {
        if (!backup || mergedIds.has(fileId)) continue;
        const job = ok && !backup.encoding && remoteMeta ? historyJobId : undefined;
        const id = await saveLocalConflictBackup(backup, job);
        if (job) temporary.set(fileId, id);
      }
      if (!remoteMeta) continue;
      const changes: ResolvedCacheChange[] = [];
      const byId = new Map(results.map(r => [r.fileId, r]));
      for (const item of items) {
        const { fileId } = item;
        const result = byId.get(fileId);
        if (!result?.ok) continue;
        const keepLocal = item.choice === "local";
        const snapshot = snapshots.get(fileId);
        const file = result.file;
        if (!file) {
          if (!keepLocal && item.isEditDelete) changes.push({ fileId, snapshot, keepLocal });
          continue;
        }
        const merged = mergedIds.has(fileId);
        const source = merged ? { content: item.localContent, encoding: undefined } : keepLocal ? snapshot : file;
        if (source?.content == null || !remoteMeta.files[file.fileId]) continue;
        changes.push({
          fileId, snapshot, keepLocal, merged, size: remoteMeta.files[file.fileId].size,
          replacement: {
            fileId: file.fileId, fileName: file.fileName, content: source.content, encoding: source.encoding,
            md5Checksum: file.md5Checksum, modifiedTime: file.modifiedTime, cachedAt: Date.now(),
          },
        });
      }
      if (!changes.length) continue;
      await awaitPendingCacheSaves();
      await commitConflictResolutions(changes, remoteMeta.lastUpdatedAt, cancelDeletion);
      lastMeta = remoteMeta;
      completed += changes.length;
      for (const { fileId, keepLocal, replacement, merged } of changes) {
        if (merged) window.dispatchEvent(new CustomEvent("dashboard-data-changed", { detail: { folder: replacement?.fileName?.split("/").slice(0, -1).join("/") } }));
        if (merged || !keepLocal || replacement?.fileId !== fileId) pulled.push(replacement?.fileId ?? fileId);
      }
      onCommitted(new Set(changes.map(c => c.fileId)));
      if (historyJobId) void confirmHistory(historyJobId, temporary);
    }
  } finally {
    if (lastMeta) {
      await updateCachedRemoteMetaFromSyncMeta(lastMeta);
      // The sync-complete listeners refresh both counts and the tree once.
      window.dispatchEvent(new Event("sync-complete"));
      if (pulled.length) window.dispatchEvent(new CustomEvent("files-pulled", { detail: { fileIds: pulled } }));
    }
  }
  if (completed !== choices.length) throw new Error("Some conflicts could not be resolved. Pull again to refresh.");
}
