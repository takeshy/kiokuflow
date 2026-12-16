import { useState, useCallback, useEffect, useRef } from "react";
import { useEnterpriseSelection } from "~/contexts/EnterpriseContext";
import {
  getLocalSyncMeta,
  getCachedFile,
  setCachedFile,
  applyPushBatch,
  commitIncrementalPull,
  readSyncFiles,
  type PullChange,
  deleteCachedFile,
  getAllCachedFileIds,
  commitFullPull,
  getLocallyModifiedFileIds,
  getEditHistoryForFile,
  getCachedRemoteMeta,
  setCachedRemoteMeta,
  deleteEditHistoryEntry,
  pruneOrphanedEditHistory,
  getPendingDeletions,
  patchLocalSyncMeta,
  type LocalSyncMeta,
} from "~/services/indexeddb-cache-drive";
import { addCommitBoundary } from "~/services/edit-history-local";
import { preparePushBatch, uploadPushBatch } from "~/services/sync-push-client";
import { resolveDriveChoices, resumeConflictHistory } from "./resolve-drive-conflicts";
import type { ConflictChoice } from "~/services/conflict-resolution";
import { awaitPendingCacheSaves } from "~/services/cache-save-queue";
import { awaitPendingMigrations } from "~/services/pending-file-migration";
import { runSyncStep } from "~/services/sync-step";
import { ragRegisterInBackground } from "~/services/rag-sync";
import { createDriveDownloader } from "~/services/drive-download";
import { cacheDrivePdf, manualCacheRoute, retainLargePdf } from "~/services/pdf-cache";
import { fullPullCacheRecord, type FullPullFilePayload } from "~/services/full-pull-cache";
import {
  isSyncExcludedPath,
  isGoogleWorkspaceMimeType,
  shouldTreatAsBinaryFile,
  isLargeFile,
  getSyncCompletionStatus,
  SYNC_EXCLUDED_FILE_NAMES,
} from "~/services/sync-client-utils";
import { computeSyncDiff, type SyncMeta } from "~/services/sync-diff";
import {
  collectTrackedIds,
  collectPushCandidates,
  filterActionablePull,
  resurrectDeletedFileAsNew,
  updateCachedRemoteMetaFromSyncMeta,
  cancelPendingDeletionsChangedOnRemote,
} from "./sync-utils";

export interface ConflictInfo {
  fileId: string;
  fileName: string;
  localChecksum: string;
  remoteChecksum: string;
  localModifiedTime: string;
  remoteModifiedTime: string;
  isEditDelete?: boolean;
  timelineBase?: string;
}

export type SyncStatus = "idle" | "pushing" | "pulling" | "conflict" | "warning" | "error";

async function localEditTime(fileId: string): Promise<string> {
  const history = await getEditHistoryForFile(fileId);
  return [...(history?.diffs ?? [])].reverse().find((entry) => entry.diff !== "")?.timestamp ?? "";
}

export function useSync() {
  // Drive push/pull is inert while a project mount is selected — the IDE
  // then syncs through useStorageSync and this hook's outputs are unused.
  const projectActive = useEnterpriseSelection() !== null;
  // Ref mirror so long-lived callbacks observe the latest value without
  // re-creating on every selection change.
  const projectActiveRef = useRef(projectActive);
  projectActiveRef.current = projectActive;
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<ConflictInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [localModifiedCount, setLocalModifiedCount] = useState(0);
  const [remoteModifiedCount, setRemoteModifiedCount] = useState(0);
  const [cachingProgress, setCachingProgress] = useState<{ total: number; done: number } | null>(null);

  // Mutex to prevent concurrent sync operations (push/pull/resolve/fullPull)
  const syncLockRef = useRef(false);

  /**
   * Compute both push and pull counts from a single diff to keep them in sync.
   * Accepts optional freshRemoteMeta so callers with fresh server data (e.g.
   * checkRemoteChanges, push rejection) can avoid reading stale cached meta.
   */
  const refreshSyncCounts = useCallback(async (freshRemoteMeta?: SyncMeta | null) => {
    if (projectActiveRef.current) return;
    try {
      const cachedRemote = await getCachedRemoteMeta();
      const remoteMeta = freshRemoteMeta !== undefined
        ? freshRemoteMeta
        : cachedRemote
          ? {
              lastUpdatedAt: cachedRemote.lastUpdatedAt,
              // Exclude local-only "new:" entries so they aren't treated as remote files
              files: Object.fromEntries(
                Object.entries(cachedRemote.files).filter(([id]) => !id.startsWith("new:"))
              ),
            }
          : null;
      const localMeta = await getLocalSyncMeta();
      // Pass cachedRemote (unfiltered), not remoteMeta — pending-migration
      // `new:` entries would otherwise look orphaned and get pruned.
      await pruneOrphanedEditHistory(
        collectTrackedIds(localMeta?.files, cachedRemote?.files),
      );
      const ids = await getLocallyModifiedFileIds();
      const diff = computeSyncDiff(
        localMeta ?? null,
        remoteMeta,
        ids
      );
      const remoteFiles = remoteMeta?.files ?? {};
      const localFiles = localMeta?.files ?? {};

      // --- Push count ---
      const pushCandidates = await collectPushCandidates(ids, remoteFiles);
      const pendingDeletions = await getPendingDeletions();
      setLocalModifiedCount(pushCandidates.length + pendingDeletions.length);

      // --- Pull count ---
      // When remoteMeta is null (no sync meta on Drive), there is nothing to pull.
      if (!remoteMeta) {
        setRemoteModifiedCount(0);
      } else {
        // Shared filters (see filterActionablePull) keep the badge, the pull
        // dialog, and the push pre-check consistent. remoteOnly is not counted:
        // background polling auto-registers new remote files as uncached entries.
        const actionable = await filterActionablePull(diff, localFiles, remoteFiles);
        setRemoteModifiedCount(
          actionable.toPull.length +
          actionable.deletedOnRemote.length +
          actionable.editDeleteConflicts.length +
          actionable.conflicts.length
        );
      }
    } catch {
      // ignore
    }
  }, []);

  // Listen for file-modified events to update counts in real-time
  useEffect(() => {
    if (projectActive) return;
    // "file-modified" fires on every debounced auto-save. Recomputing the
    // counts reverse-applies the edit history of every dirty file, so coalesce
    // bursts instead of running that scan once per keystroke batch.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const debouncedHandler = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void refreshSyncCounts();
      }, 250);
    };
    const immediateHandler = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      void refreshSyncCounts();
    };
    const correctionHandler = (e: Event) => {
      const { type, count } = (e as CustomEvent).detail;
      if (type === "pull") setRemoteModifiedCount(count);
      else if (type === "push") setLocalModifiedCount(count);
    };
    window.addEventListener("file-modified", debouncedHandler);
    window.addEventListener("sync-complete", immediateHandler);
    window.addEventListener("sync-counts-corrected", correctionHandler);
    refreshSyncCounts();
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("file-modified", debouncedHandler);
      window.removeEventListener("sync-complete", immediateHandler);
      window.removeEventListener("sync-counts-corrected", correctionHandler);
    };
  }, [refreshSyncCounts, projectActive]);

  // Ref to access syncStatus inside interval without re-creating it
  const syncStatusRef = useRef(syncStatus);
  syncStatusRef.current = syncStatus;

  // Check remote changes by fetching fresh remoteMeta, then recompute both counts
  const checkRemoteChanges = useCallback(async () => {
    if (projectActiveRef.current) return;
    try {
      if (!navigator.onLine) return;
      if (syncStatusRef.current !== "idle") return;
      void resumeConflictHistory();
      const res = await fetch("/api/sync?view=meta");
      if (!res.ok) return;
      const data = await res.json();
      const remoteMeta = data.remoteMeta as SyncMeta | null;

      // Cache remoteMeta in IndexedDB for pull dialog to use
      if (remoteMeta) {
        const existingCached = await getCachedRemoteMeta();
        const remoteChanged = existingCached?.lastUpdatedAt !== remoteMeta.lastUpdatedAt;
        const localMeta = await getLocalSyncMeta();
        const localFiles = localMeta?.files ?? {};
        // A queued deletion loses to a remote edit made after it was queued.
        // Cancel the reservation so the file re-enters CachedRemoteMeta below
        // and shows up as a pending pull instead of being hidden.
        const { remaining: pendingDeletionIds, cancelled: cancelledDeletions } =
          await cancelPendingDeletionsChangedOnRemote(localFiles, remoteMeta.files);
        // Preserve local-only "new:" entries that haven't been migrated to Drive yet
        const mergedFiles = Object.fromEntries(
          Object.entries(remoteMeta.files).filter(([id]) => !pendingDeletionIds.has(id)),
        );
        if (existingCached) {
          for (const [id, entry] of Object.entries(existingCached.files)) {
            if (id.startsWith("new:") && !(id in mergedFiles)) {
              mergedFiles[id] = entry;
            }
          }
        }
        await setCachedRemoteMeta({
          id: "current",
          rootFolderId: existingCached?.rootFolderId ?? "",
          lastUpdatedAt: remoteMeta.lastUpdatedAt,
          files: mergedFiles,
          cachedAt: Date.now(),
        });

        // Auto-register new remote files into localSyncMeta as uncached entries.
        // Without this, newly-created files on Drive would inflate the pull badge.
        // Tree is always visible; content is lazy-fetched by useFileWithCache.
        const newEntries: Record<string, LocalSyncMeta["files"][string]> = {};
        for (const [id, f] of Object.entries(remoteMeta.files)) {
          if (pendingDeletionIds.has(id)) continue;
          if (localFiles[id]) continue;
          if (SYNC_EXCLUDED_FILE_NAMES.has(f.name)) continue;
          newEntries[id] = {
            md5Checksum: f.md5Checksum,
            modifiedTime: f.modifiedTime,
            name: f.name,
            size: f.size,
          };
        }

        // Auto-clean stale entries: in localMeta but not in remoteMeta,
        // with no cached content. These are locally-deleted files whose
        // metadata is stale — no user action needed.
        const missing = Object.keys(localFiles).filter(id => !id.startsWith("new:") && !remoteMeta.files[id]);
        const cached = await readSyncFiles(missing, () => true);
        const staleIds = missing.filter(id => !cached.has(id));

        const newCount = Object.keys(newEntries).length;
        const metaChanged = newCount > 0 || staleIds.length > 0;
        if (metaChanged) {
          for (const id of staleIds) await deleteEditHistoryEntry(id);
          // Apply as a delta against the *current* stored meta: the per-file
          // cache reads above take a while, and a migration or file creation
          // that landed meanwhile must not be clobbered by a stale snapshot.
          await patchLocalSyncMeta((meta) => {
            let changed = false;
            for (const [id, entry] of Object.entries(newEntries)) {
              if (!meta.files[id]) { meta.files[id] = entry; changed = true; }
            }
            for (const id of staleIds) {
              if (meta.files[id]) { delete meta.files[id]; changed = true; }
            }
            return changed;
          }, { createIfMissing: newCount > 0 });
        }

        // Toast when a previous sync exists — the first ever fetch would flag the
        // entire workspace as "new", which is noise. existingCached being present
        // is the best signal that the user has synced this workspace before.
        // Filter out excluded prefixes (history/, plugins/, sync_conflicts/ ...)
        // so internal churn does not surface as user-facing notifications.
        if (newCount > 0 && existingCached) {
          const visibleNames = Object.values(newEntries)
            .map((e) => e.name)
            .filter((n): n is string => !!n && !isSyncExcludedPath(n))
            .sort();
          if (visibleNames.length > 0) {
            window.dispatchEvent(new CustomEvent("show-toast", {
              detail: {
                key: "sync.newFilesDetected",
                params: { count: visibleNames.length, names: visibleNames.join("\n") },
                // Persistent: require a manual close so the full list stays readable.
                durationMs: 0,
              },
            }));
          }
        }

        if (cancelledDeletions.length > 0) {
          const names = cancelledDeletions
            .map((id) => remoteMeta.files[id]?.name ?? localFiles[id]?.name ?? id)
            .sort();
          window.dispatchEvent(new CustomEvent("show-toast", {
            detail: {
              key: "sync.deletionCancelledByRemote",
              params: { count: names.length, names: names.join("\n") },
              durationMs: 0,
            },
          }));
        }

        // Rebuild tree when the remote meta changed or we auto-registered/cleaned entries.
        // No detail → handler re-reads CachedRemoteMeta + localMeta itself.
        if (remoteChanged || metaChanged || cancelledDeletions.length > 0) {
          window.dispatchEvent(new Event("tree-meta-updated"));
        }
      }

      // Recompute both push and pull counts from the fresh remoteMeta
      await refreshSyncCounts(remoteMeta ?? null);
    } catch {
      // ignore network errors
    }
  }, [refreshSyncCounts]);

  // Poll remote changes every 5 minutes + initial check. Also re-check when the
  // tab becomes visible again or the network comes back: the Pull button is
  // disabled while the badge reads 0, so without this a user returning to the
  // tab could wait a full interval before another device's push shows up.
  useEffect(() => {
    if (projectActive) return;
    checkRemoteChanges();
    const interval = setInterval(checkRemoteChanges, 5 * 60 * 1000);
    let lastVisibilityCheck = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastVisibilityCheck < 30 * 1000) return;
      lastVisibilityCheck = Date.now();
      void checkRemoteChanges();
    };
    const onOnline = () => { void checkRemoteChanges(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [checkRemoteChanges, projectActive]);

  const push = useCallback(async () => {
    if (projectActiveRef.current) return;
    if (syncLockRef.current) { console.warn("[useSync] push skipped: sync already in progress"); return; }
    syncLockRef.current = true;
    setSyncStatus("pushing");
    setError(null);
    try {
      // 0. Drain any in-flight `new:` file migrations before diff.
      // Push filters out `new:` IDs (they have no real Drive file yet), so
      // files still mid-migration would be silently dropped. Waiting here
      // also serializes against concurrent _sync-meta.json writes.
      await runSyncStep("waiting for new files", () => awaitPendingMigrations());
      await runSyncStep("saving local edits", () => awaitPendingCacheSaves());

      // 1. Fetch fresh remoteMeta (push always uses latest)
      const syncData = await runSyncStep("reading Drive metadata", async (signal) => {
        const syncRes = await fetch("/api/sync?view=meta", { signal });
        if (!syncRes.ok) throw new Error("Failed to fetch remote meta");
        return syncRes.json();
      });
      const remoteMeta = syncData.remoteMeta as SyncMeta | null;

      // 2. Get local state
      const [localMeta, modifiedIds] = await Promise.all([getLocalSyncMeta(), getLocallyModifiedFileIds()]);

      // Queued deletions whose Drive file changed since they were queued are
      // cancelled here (same rule as background polling) so that the pull
      // dialog opened from the rejection below actually lists the file.
      await cancelPendingDeletionsChangedOnRemote(localMeta?.files ?? {}, remoteMeta?.files ?? {});

      // 3. Compute diff client-side
      const diff = computeSyncDiff(localMeta ?? null, remoteMeta, modifiedIds);

      // 4. Reject push when remote has pending changes (pull first).
      // Apply the same filters as the pull badge (filterActionablePull) so the
      // gate and the UI agree — otherwise a badge showing 0 could still be
      // rejected with "Pull first". remoteOnly files do not block push.
      const actionable = await filterActionablePull(
        diff,
        localMeta?.files ?? {},
        remoteMeta?.files ?? {}
      );
      if (
        actionable.conflicts.length > 0
        || actionable.editDeleteConflicts.length > 0
        || actionable.toPull.length > 0
        || actionable.deletedOnRemote.length > 0
      ) {
        // Update cached remoteMeta so subsequent pull uses the fresh data
        if (remoteMeta) {
          const existingCached = await getCachedRemoteMeta();
          // Preserve local-only "new:" entries
          const pendingDeletionIds = new Set((await getPendingDeletions()).map((entry) => entry.fileId));
          const mergedFiles = Object.fromEntries(
            Object.entries(remoteMeta.files).filter(([id]) => !pendingDeletionIds.has(id)),
          );
          if (existingCached) {
            for (const [id, entry] of Object.entries(existingCached.files)) {
              if (id.startsWith("new:") && !(id in mergedFiles)) {
                mergedFiles[id] = entry;
              }
            }
          }
          await setCachedRemoteMeta({
            id: "current",
            rootFolderId: existingCached?.rootFolderId ?? "",
            lastUpdatedAt: remoteMeta.lastUpdatedAt,
            files: mergedFiles,
            cachedAt: Date.now(),
          });
          // Recompute both push and pull counts from the fresh remoteMeta
          await refreshSyncCounts(remoteMeta);
        }
        setError("settings.sync.pushRejected");
        setSyncStatus("error");
        return;
      }

      // 5. Collect queued soft deletions. They are sent in the same request as
      // file updates below so Push needs only one mutating API round-trip.
      const [pendingDeletions, cachedRemote] = await Promise.all([getPendingDeletions(), getCachedRemoteMeta()]);

      // 6. Collect modified files and batch update on Drive.
      // All editHistory ids are eligible: tracked files and new/untracked
      // files alike (e.g. right after new: → Drive migration).
      const { filesToPush, reverted, binaryVersions } = await preparePushBatch(modifiedIds, cachedRemote?.files, remoteMeta?.files);

      // Batch push files to Drive via single API call
      const pushedResultIds = new Set<string>();
      let skippedCount = 0;
      if (filesToPush.length > 0 || pendingDeletions.length > 0) {
        const pushData = await runSyncStep("uploading files to Drive (completion unconfirmed)", signal =>
          uploadPushBatch(filesToPush, pendingDeletions.map(d => d.fileId), remoteMeta, syncData.compactPush === true, signal),
        );
        skippedCount = Array.isArray(pushData.skippedFileIds)
          ? pushData.skippedFileIds.length
          : 0;
        const failedDeletionIds = new Set<string>(pushData.failedDeletionFileIds ?? []);
        if (failedDeletionIds.size > 0) skippedCount += failedDeletionIds.size;

        // Update IndexedDB cache with new checksums/timestamps. The dirty
        // marker is cleared atomically and only when the cache still holds the
        // pushed snapshot — edits made while the request was in flight stay
        // dirty so the next Push uploads them.
        const results = pushData.results as Array<{ fileId: string; md5Checksum: string; modifiedTime: string }>;
        const sentContent = new Map(filesToPush.map(file => [file.fileId, file.content]));
        await applyPushBatch(results.flatMap(result => {
          pushedResultIds.add(result.fileId);
          const content = sentContent.get(result.fileId);
          return content === undefined ? [] : [{ fileId: result.fileId, content, binaryVersion: binaryVersions.get(result.fileId), metadata: result }];
        }), pendingDeletions.filter(entry => !failedDeletionIds.has(entry.fileId)));

        // Merge only the pushed files' entries into localSyncMeta. The
        // returned remoteMeta may contain concurrent changes from other
        // devices (the server re-reads the latest meta before writing);
        // copying it wholesale would mark those files as synced without
        // their content ever being pulled, hiding the updates forever.
        // A compact no-op response reuses the complete preflight snapshot.
        const returnedMeta = (pushData.remoteMeta as SyncMeta | null) ?? remoteMeta;
        if (returnedMeta) {
          await patchLocalSyncMeta((meta) => {
            for (const result of results) {
              const entry = returnedMeta.files[result.fileId];
              // A reconciled response can include a newer concurrent write.
              // Only the uploaded revision is a valid local baseline.
              const sent = remoteMeta?.files[result.fileId];
              meta.files[result.fileId] = {
                md5Checksum: result.md5Checksum,
                modifiedTime: result.modifiedTime,
                name: sent?.name ?? entry?.name,
                size: entry?.md5Checksum === result.md5Checksum ? entry.size : undefined,
              };
            }
            meta.lastUpdatedAt = returnedMeta.lastUpdatedAt;
            return true;
          }, { createIfMissing: true });
          await updateCachedRemoteMetaFromSyncMeta(returnedMeta);
        }
      }

      // Clear edit history for reverted files (content matches synced state, no actual diff)
      await applyPushBatch(reverted);
      const [remainingModified, remainingDeletions] = await Promise.all([getLocallyModifiedFileIds(), getPendingDeletions()]);
      setLocalModifiedCount(remainingModified.size + remainingDeletions.length);
      window.dispatchEvent(new Event("sync-complete"));

      setLastSyncTime(new Date().toISOString());
      const pushCompletion = getSyncCompletionStatus(skippedCount, "Push");
      setError(pushCompletion.error);
      setSyncStatus(pushCompletion.status);

      // RAG registration + retry in background (non-blocking)
      const successfulFiles = filesToPush.filter((f) => pushedResultIds.has(f.fileId));
      ragRegisterInBackground(successfulFiles);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Push failed");
      setSyncStatus("error");
    } finally {
      syncLockRef.current = false;
    }
  }, [refreshSyncCounts]);

  const pull = useCallback(async (ignoredIds?: Set<string>) => {
    if (projectActiveRef.current) return;
    if (syncLockRef.current) { console.warn("[useSync] pull skipped: sync already in progress"); return; }
    syncLockRef.current = true;
    setSyncStatus("pulling");
    setError(null);
    try {
      await awaitPendingCacheSaves();
      // 1. Get fresh remoteMeta from server (always fetch to avoid stale cache)
      let remoteMeta: SyncMeta | null = null;
      const res = await fetch("/api/sync?view=meta");
      if (!res.ok) throw new Error("Failed to fetch remote meta");
      const data = await res.json();
      remoteMeta = data.remoteMeta as SyncMeta | null;

      // 2. Get local state
      const [localMeta, modifiedIds, pending] = await Promise.all([
        getLocalSyncMeta(), getLocallyModifiedFileIds(), getPendingDeletions(),
      ]);

      // 3. Compute diff client-side
      const diff = computeSyncDiff(localMeta ?? null, remoteMeta, modifiedIds);

      // 4. Handle conflicts (including edit-delete conflicts)
      const editDeleteConflictInfos: ConflictInfo[] = [];
      if (diff.editDeleteConflicts.length > 0) {
        const localFiles = localMeta?.files ?? {};
        for (const fid of diff.editDeleteConflicts) {
          const cached = await getCachedFile(fid);
          editDeleteConflictInfos.push({
            fileId: fid,
            fileName: cached?.fileName || fid,
            localChecksum: localFiles[fid]?.md5Checksum ?? "",
            remoteChecksum: "",
            localModifiedTime: "",
            remoteModifiedTime: "",
            isEditDelete: true,
          });
        }
      }
      const allConflicts: ConflictInfo[] = [...diff.conflicts, ...editDeleteConflictInfos];
      for (const conflict of allConflicts) {
        conflict.localModifiedTime = await localEditTime(conflict.fileId);
      }

      // 5. Clean up localOnly files (deleted on remote).
      // Skip "new:" files and entries that exist only in editHistory — both are
      // local-only creations awaiting push (counted in the push badge), not
      // remote deletions. Deleting them here would destroy unpushed work.
      const localMetaFiles = localMeta?.files ?? {};
      const deletedRemotely = diff.localOnly.filter(
        id => !id.startsWith("new:") && (id in localMetaFiles)
      );
      // An ignored deletion means "keep this file". Simply skipping it would
      // leave the only copy in the local cache, which the next cache clear
      // would destroy — the file is gone from Drive. Instead the deletion is
      // accepted and the content is re-registered as a NEW local file, which
      // the pending migration uploads to Drive again.
      const ignoredDeletions = ignoredIds
        ? deletedRemotely.filter(id => ignoredIds.has(id))
        : [];
      const localOnlyReal = deletedRemotely.filter(id => !ignoredIds?.has(id));
      let resurrectedAny = false;
      const removedMetaIds: string[] = [];
      for (const fid of ignoredDeletions) {
        const newId = await resurrectDeletedFileAsNew(fid, localMetaFiles[fid]?.name);
        if (!newId) {
          // Nothing cached to keep — apply the deletion like any other.
          await deleteCachedFile(fid);
        }
        await deleteEditHistoryEntry(fid);
        removedMetaIds.push(fid);
        if (newId) resurrectedAny = true;
      }
      if (removedMetaIds.length > 0) {
        // Delta against the stored meta (not the snapshot read above) so
        // entries written concurrently by migration/file creation survive.
        await patchLocalSyncMeta((meta) => {
          let changed = false;
          for (const fid of removedMetaIds) {
            if (meta.files[fid]) { delete meta.files[fid]; changed = true; }
          }
          return changed;
        });
      }

      // 6. Download non-conflict files via pullDirect
      // remoteOnly files (new files from other devices) are registered as metadata-only
      // (uncached) — content is lazy-fetched when the user opens the file.
      const allFilesToPull = [...diff.toPull, ...diff.remoteOnly];
      const remoteFiles = remoteMeta?.files ?? {};
      const remoteOnlySet = new Set(diff.remoteOnly);

      // toPull entries that need no download: sync-excluded paths and files
      // whose cached content already matches the remote checksum (lazy-fetched
      // while localMeta was stale). Their localMeta entry is still updated
      // below so they stop appearing as pending remote changes.
      const metadataOnlyIds = new Set<string>();
      const checksums = await readSyncFiles(diff.toPull.filter(id => !ignoredIds?.has(id)), file => file.md5Checksum);
      for (const id of diff.toPull) {
        const name = remoteFiles[id]?.name;
        // Workspace-native files (Docs/Sheets/Slides) have no downloadable
        // content: pullDirect skips them, so without this they would never
        // be applied and would stay pending after every pull.
        if ((name && isSyncExcludedPath(name)) || isGoogleWorkspaceMimeType(remoteFiles[id]?.mimeType)) {
          metadataOnlyIds.add(id);
          continue;
        }
        const checksum = checksums.get(id);
        if (checksum && checksum === remoteFiles[id]?.md5Checksum) {
          metadataOnlyIds.add(id);
        }
      }

      // Separate ignored modified files. Ignore means leave the local baseline
      // untouched so the remote change remains pending for a later pull.
      const ignoredModifiedIds = new Set(
        ignoredIds ? diff.toPull.filter(id => ignoredIds.has(id)) : []
      );
      const filesToPull = allFilesToPull.filter(id => !ignoredModifiedIds.has(id));

      const changes: PullChange[] = localOnlyReal.map(fileId => ({ fileId, action: "remove" }));
      if (filesToPull.length > 0) {
        const isMobile = window.matchMedia("(max-width: 768px)").matches;

        // Skip downloading: new remote files (uncached by design), binary on
        // mobile, large files, and metadata-only entries (already current/excluded)
        const filesToDownload = filesToPull.filter((id) => {
          if (remoteOnlySet.has(id)) return false;
          if (metadataOnlyIds.has(id)) return false;
          if (isMobile && shouldTreatAsBinaryFile(remoteFiles[id]?.name, remoteFiles[id]?.mimeType)) return false;
          if (isLargeFile(remoteFiles[id]?.size)) return false;
          return true;
        });

        // Build mimeTypes map so server can use readFileBase64 for binary files
        const mimeTypes: Record<string, string> = {};
        const fileNames: Record<string, string> = {};
        for (const id of filesToDownload) {
          if (remoteFiles[id]?.mimeType) mimeTypes[id] = remoteFiles[id].mimeType;
          if (remoteFiles[id]?.name) fileNames[id] = remoteFiles[id].name;
        }

        const downloading = new Set(filesToDownload);
        for (const fileId of filesToPull) {
          if (downloading.has(fileId)) continue;
          const { name, md5Checksum, modifiedTime, size } = remoteFiles[fileId];
          // New files load lazily. Keep matching content on rename, but
          // evict stale bytes for downloads skipped due to mobile/size limits.
          changes.push({
            fileId, entry: { name, md5Checksum, modifiedTime, size },
            action: remoteOnlySet.has(fileId) ? "register" : metadataOnlyIds.has(fileId) ? "rename" : "evict",
          });
        }

        if (filesToDownload.length > 0) {
          const pullRes = await fetch("/api/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "pullDirect", fileIds: filesToDownload, mimeTypes, fileNames }),
          });
          if (!pullRes.ok) throw new Error("Failed to pull changes");
          const pullData = await pullRes.json();

          for (const file of pullData.files as Array<{ fileId: string; content: string; encoding?: "base64" }>) {
            if (!downloading.delete(file.fileId)) throw new Error("Unexpected file in Pull response");
            const { name, md5Checksum, modifiedTime, size } = remoteFiles[file.fileId];
            changes.push({
              action: "replace", fileId: file.fileId, entry: { name, md5Checksum, modifiedTime, size },
              file: { ...file, md5Checksum, modifiedTime, fileName: name, cachedAt: Date.now() },
            });
          }
          if (downloading.size) throw new Error("Incomplete Pull response");
        }
      }

      // 7. Apply bytes, renames, evictions and baseline changes together.
      // An edit made while downloading must become a conflict, even on deletion.
      await awaitPendingCacheSaves();
      const committed = await commitIncrementalPull(changes, pending);
      for (const fileId of committed.conflicts) {
        const local = localMetaFiles[fileId];
        const remote = remoteFiles[fileId];
        allConflicts.push({
          fileId, fileName: remote?.name ?? local?.name ?? fileId,
          localChecksum: local?.md5Checksum ?? "", remoteChecksum: remote?.md5Checksum ?? "",
          localModifiedTime: await localEditTime(fileId), remoteModifiedTime: remote?.modifiedTime ?? "",
          isEditDelete: !remote,
        });
      }

      if (remoteMeta) await updateCachedRemoteMetaFromSyncMeta(remoteMeta);

      // 8. Dispatch events and update counts
      if (resurrectedAny) {
        // Re-render the tree with the `new:` entries, then upload them to
        // Drive as new files.
        window.dispatchEvent(new Event("tree-meta-updated"));
        window.dispatchEvent(new Event("pending-files-created"));
      }
      if (allFilesToPull.length > 0 || localOnlyReal.length > 0 || resurrectedAny) {
        setLastSyncTime(new Date().toISOString());
        window.dispatchEvent(new Event("sync-complete"));
        if (committed.applied.length > 0) {
          window.dispatchEvent(new CustomEvent("files-pulled", { detail: { fileIds: committed.applied } }));
        }
      }
      const remainingModified = await getLocallyModifiedFileIds();
      setLocalModifiedCount(remainingModified.size);

      // 9. Handle conflicts after downloading non-conflict files
      if (allConflicts.length > 0) {
        setConflicts(allConflicts);
        setSyncStatus("conflict");
      } else {
        setRemoteModifiedCount(0);
        setSyncStatus("idle");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Pull failed");
      setSyncStatus("error");
    } finally {
      syncLockRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (projectActive) return;
    const showTimelineConflict = (event: Event) => {
      const conflict = (event as CustomEvent<ConflictInfo>).detail;
      setConflicts(prev => [...prev.filter(c => c.fileId !== conflict.fileId), conflict]);
      setSyncStatus("conflict");
    };
    window.addEventListener("timeline-merge-needed", showTimelineConflict);
    return () => window.removeEventListener("timeline-merge-needed", showTimelineConflict);
  }, [projectActive]);

  // When all conflicts are resolved, transition to idle (non-conflict files already downloaded)
  useEffect(() => {
    if (syncStatus === "conflict" && conflicts.length === 0) {
      setSyncStatus("idle");
    }
  }, [syncStatus, conflicts.length]);

  const resolveConflicts = useCallback(async (choices: ConflictChoice[], cancelDeletion = false) => {
    if (projectActiveRef.current) throw new Error("Drive is not active");
    if (syncLockRef.current) throw new Error("Sync already in progress");
    syncLockRef.current = true;
    setError(null);
    try {
      await resolveDriveChoices(choices, cancelDeletion, (ids) => {
        setConflicts(prev => prev.filter(c => !ids.has(c.fileId)));
      });
      setSyncStatus("idle");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Resolve failed");
      setSyncStatus("error");
      throw err;
    } finally {
      syncLockRef.current = false;
    }
  }, []);

  const restoreFile = useCallback(async (fileId: string) => {
    if (projectActiveRef.current) throw new Error("Drive restoration is unavailable on this mount");
    if (syncLockRef.current) throw new Error("Sync already in progress");
    // Pending new files have no stable Drive identity yet.
    if (fileId.startsWith("new:")) throw new Error("This file has not been created on Drive yet");
    const res = await fetch("/api/sync?view=meta");
    if (!res.ok) throw new Error("Failed to check Drive state");
    const data = await res.json();
    if (!data.remoteMeta?.files) throw new Error("Invalid Drive state");
    const exists = !!data.remoteMeta.files[fileId];
    await resolveConflicts([{ fileId, choice: "remote", isEditDelete: !exists }], true);
    await checkRemoteChanges();
  }, [resolveConflicts, checkRemoteChanges]);

  const fullPull = useCallback(async () => {
    if (projectActiveRef.current) return;
    if (syncLockRef.current) { console.warn("[useSync] fullPull skipped: sync already in progress"); return; }
    syncLockRef.current = true;
    setSyncStatus("pulling");
    setError(null);
    try {
      const isMobile = window.matchMedia("(max-width: 768px)").matches;

      const pending = await getPendingDeletions();
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "fullPull",
          // Full Pull is authoritative. A cached checksum is the last remote
          // baseline and can still match after the local bytes were edited.
          // Always fetch eligible remote content before clearing edit history.
          skipBinaryContent: isMobile,
          skipLargeFiles: true,
        }),
      });

      if (!res.ok) throw new Error("Full pull failed");
      const data = await res.json();

      // Update local cache with all downloaded files
      const updatedMeta: LocalSyncMeta = {
        id: "current",
        lastUpdatedAt: new Date().toISOString(),
        files: {},
      };

      // Include skipped files in meta too (including binary files not downloaded on mobile)
      for (const [fileId, fileMeta] of Object.entries(data.remoteMeta.files as Record<string, { name?: string; md5Checksum: string; modifiedTime: string; size?: string }>)) {
        // System files (e.g. legacy _encrypted-auth.json entries) never belong in local sync meta
        if (fileMeta.name && SYNC_EXCLUDED_FILE_NAMES.has(fileMeta.name)) continue;
        updatedMeta.files[fileId] = {
          md5Checksum: fileMeta.md5Checksum,
          modifiedTime: fileMeta.modifiedTime,
          name: fileMeta.name,
          size: fileMeta.size,
        };
      }

      for (const file of data.files as FullPullFilePayload[]) {
        if (!file.encoding) await addCommitBoundary(file.fileId);
        await setCachedFile(fullPullCacheRecord(file));
      }

      // Delete cached files that no longer exist on remote,
      // or binary files that should not be cached on mobile
      const remoteMetaFiles = (data.remoteMeta as SyncMeta).files;
      const remoteFileIds = new Set(Object.keys(remoteMetaFiles));
      const allCachedIds = await getAllCachedFileIds();
      for (const cachedId of allCachedIds) {
        if (!remoteFileIds.has(cachedId)) {
          await deleteCachedFile(cachedId);
        } else if (
          isMobile
          && shouldTreatAsBinaryFile(
            remoteMetaFiles[cachedId]?.name,
            remoteMetaFiles[cachedId]?.mimeType,
          )
        ) {
          await deleteCachedFile(cachedId);
        } else if (isLargeFile(remoteMetaFiles[cachedId]?.size)) {
          // Only retain read-only PDFs whose actual bytes match the new snapshot.
          if (!await retainLargePdf(cachedId, remoteMetaFiles[cachedId], isMobile)) {
            await deleteCachedFile(cachedId);
          }
        }
      }

      await commitFullPull(updatedMeta, pending);
      // Full pull is authoritative — overwrite CachedRemoteMeta WITHOUT merging "new:" entries.
      // Any pending local-only files are discarded along with their edit history (cleared above).
      if (data.remoteMeta) {
        const existing = await getCachedRemoteMeta();
        if (existing) {
          await setCachedRemoteMeta({
            id: "current",
            rootFolderId: existing.rootFolderId,
            lastUpdatedAt: (data.remoteMeta as SyncMeta).lastUpdatedAt,
            files: (data.remoteMeta as SyncMeta).files,
            cachedAt: Date.now(),
          });
        }
      }
      setLastSyncTime(new Date().toISOString());
      window.dispatchEvent(new Event("sync-complete"));
      const pulledIds = (data.files as { fileId: string }[]).map((f) => f.fileId);
      if (pulledIds.length > 0) {
        window.dispatchEvent(new CustomEvent("files-pulled", { detail: { fileIds: pulledIds } }));
      }
      const remainingModified = await getLocallyModifiedFileIds();
      setLocalModifiedCount(remainingModified.size);
      setRemoteModifiedCount(0);
      setSyncStatus("idle");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Full pull failed");
      setSyncStatus("error");
    } finally {
      syncLockRef.current = false;
    }
  }, []);

  const clearError = useCallback(() => {
    setError(null);
    setSyncStatus((prev) => (prev === "error" ? "idle" : prev));
  }, []);

  const cacheFilesByIds = useCallback(async (fileIds: string[]) => {
    if (projectActiveRef.current) return;
    if (fileIds.length === 0) return;
    if (syncLockRef.current) { console.warn("[useSync] cacheFilesByIds skipped: sync already in progress"); return; }

    const remote = await getCachedRemoteMeta();
    const remoteFiles = remote?.files ?? {};
    const isMobile = window.matchMedia("(max-width: 768px)").matches;

    const targets: string[] = [];
    const pdfIds: string[] = [];
    for (const id of fileIds) {
      const route = manualCacheRoute(remoteFiles[id], isMobile);
      if (route === "pdf") pdfIds.push(id);
      if (route === "batch") targets.push(id);
    }
    const total = targets.length + pdfIds.length;
    if (!total) return;

    syncLockRef.current = true;
    setSyncStatus("pulling");
    setError(null);
    setCachingProgress({ total, done: 0 });

    const CHUNK_SIZE = 200;
    try {
      for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
        const chunk = targets.slice(i, i + CHUNK_SIZE);
        const mimeTypes: Record<string, string> = {};
        const fileNames: Record<string, string> = {};
        for (const id of chunk) {
          if (remoteFiles[id]?.mimeType) mimeTypes[id] = remoteFiles[id].mimeType;
          if (remoteFiles[id]?.name) fileNames[id] = remoteFiles[id].name;
        }
        const res = await fetch("/api/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "pullDirect", fileIds: chunk, mimeTypes, fileNames }),
        });
        if (!res.ok) throw new Error("Failed to cache files");
        const data = await res.json();

        for (const file of data.files as Array<{ fileId: string; content: string; encoding?: "base64" }>) {
          const rm = remoteFiles[file.fileId];
          if (!file.encoding) await addCommitBoundary(file.fileId);
          await setCachedFile({
            fileId: file.fileId,
            content: file.content,
            md5Checksum: rm?.md5Checksum ?? "",
            modifiedTime: rm?.modifiedTime ?? "",
            cachedAt: Date.now(),
            fileName: rm?.name,
            ...(file.encoding ? { encoding: file.encoding } : {}),
          });
          window.dispatchEvent(new CustomEvent("file-cached", { detail: { fileId: file.fileId } }));
        }
        setCachingProgress({ total, done: i + chunk.length });
      }
      const download = createDriveDownloader();
      let done = targets.length;
      for (const id of pdfIds) {
        await cacheDrivePdf(id, remoteFiles[id].name, await download(id));
        setCachingProgress({ total, done: ++done });
      }
      setSyncStatus("idle");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cache failed");
      setSyncStatus("error");
    } finally {
      syncLockRef.current = false;
      setCachingProgress(null);
    }
  }, []);

  return {
    syncStatus,
    lastSyncTime,
    conflicts,
    error,
    localModifiedCount,
    remoteModifiedCount,
    cachingProgress,
    push,
    pull,
    resolveConflicts,
    fullPull,
    restoreFile,
    clearError,
    checkRemoteChanges,
    cacheFilesByIds,
  };
}
