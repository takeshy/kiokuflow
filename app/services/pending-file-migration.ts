/**
 * Migrates `new:` prefix files in IndexedDB to real Drive files.
 *
 * Exposed as a module-level singleton so both the migration hook (for
 * background triggers) and the push flow (for pre-push wait) share one
 * in-flight run. Serializes work via a single `inFlight` Promise and
 * retriggers when more pending files appear mid-run.
 */

import {
  getPendingNewFiles,
  getCachedFile,
  reserveDraftId,
  finishDriveDraft,
} from "./indexeddb-cache-drive";
import { queueCacheSave } from "./cache-save-queue";
import { mimeTypeFromFileName } from "./drive-local";
import { migratePendingTimeline } from "./pending-timeline-migration";

let inFlight: Promise<void> | null = null;
let pendingRetrigger = false;

export function pendingFileTargetName(file: { fileId: string; fileName?: string }): string {
  return file.fileName?.trim() || file.fileId.slice("new:".length);
}

async function postDrive(body: Record<string, unknown>) {
  const response = await fetch("/api/drive/files?mount=drive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Drive ${body.action} failed (${response.status})`);
  return response.json();
}

async function runOnce(): Promise<void> {
  // Every create call hits Drive; skip entirely when offline so per-file
  // fetches don't fail and spam retries on every "pending-files-created" event.
  if (typeof navigator !== "undefined" && !navigator.onLine) return;

  const pendingFiles = await getPendingNewFiles();
  if (pendingFiles.length === 0) return;

  let migratedCount = 0;

  for (const pf of pendingFiles) {
    try {
      let latest = await getCachedFile(pf.fileId);
      if (!latest) continue;
      if (await migratePendingTimeline(latest, pendingFileTargetName(latest))) { migratedCount++; continue; }
      // Persist the identity *before* sending the create. A dropped response
      // (including a failure writing sync meta) can then be retried safely.
      if (!latest.pendingRemoteFileId) {
        const { id } = await postDrive({ action: "reserveFileId" });
        if (!id) continue;
        latest = await reserveDraftId(pf.fileId, id);
        if (!latest?.pendingRemoteFileId) continue;
      }
      const id = latest.pendingRemoteFileId;
      const name = pendingFileTargetName(latest);
      const mimeType = mimeTypeFromFileName(name);
      const content = latest.encoding ? "" : latest.content;
      const created = await postDrive({ action: "createPending", fileId: id, name, mimeType, content });
      let file = created.file;
      if (file?.id !== id) continue;

      // Edits during the upload must follow this same ID, even when the user
      // cleared the text or renamed the draft.
      const current = await getCachedFile(pf.fileId);
      if (current?.pendingRemoteFileId === id) {
        latest = current;
        const currentName = pendingFileTargetName(current);
        if (file.name !== currentName) {
          file = (await postDrive({ action: "rename", fileId: id, name: currentName })).file;
        }
        if (current.encoding === "base64") {
          file = (await postDrive({ action: "updateBinary", fileId: id, content: current.content })).file;
        } else if (created.needsUpdate || content !== current.content) {
          file = (await postDrive({
            action: "update", fileId: id, content: current.content, mimeType: mimeTypeFromFileName(currentName),
          })).file;
        }
      }
      if (file?.id !== id) continue;
      const snapshot = latest;
      await queueCacheSave(pf.fileId, async () => {
        const status = await finishDriveDraft(snapshot, {
          id, name: file.name, mimeType: file.mimeType ?? mimeType,
          md5Checksum: file.md5Checksum ?? "", modifiedTime: file.modifiedTime ?? "",
          createdTime: file.createdTime ?? file.modifiedTime, size: file.size,
        });
        if (status === "changed") {
          pendingRetrigger = true;
          return;
        }
        if (status === "removed") {
          // A move can also change the temporary key while keeping the ID.
          if ((await getPendingNewFiles()).some(draft => draft.pendingRemoteFileId === id)) {
            pendingRetrigger = true;
          } else {
            await postDrive({ action: "delete", fileId: id, permanent: true });
          }
          return;
        }
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("file-id-migrated", {
            detail: { oldId: pf.fileId, newId: id, fileName: file.name, mimeType: file.mimeType },
          }));
        }
        migratedCount++;
      });
    } catch {
      // Individual file failure — retries on next trigger
    }
  }

  if (migratedCount > 0 && typeof window !== "undefined") {
    window.dispatchEvent(new Event("sync-complete"));
  }
}

function startRun(): Promise<void> {
  inFlight = (async () => {
    try {
      do {
        pendingRetrigger = false;
        await runOnce();
      } while (pendingRetrigger);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * Trigger a migration run. Callers that just created new pending work (e.g.
 * the `pending-files-created` event) use this — if a run is already in
 * flight, sets the retrigger flag so the loop re-scans after the current
 * iteration completes.
 */
export function migratePendingFiles(): Promise<void> {
  if (inFlight) {
    pendingRetrigger = true;
    return inFlight;
  }
  return startRun();
}

/**
 * Wait until no `new:` files remain. Callers that haven't added work
 * themselves (push flushing before diff) use this — it joins the current
 * run without forcing a retrigger, then re-checks and starts another run
 * if late arrivals slipped in.
 */
export async function awaitPendingMigrations(): Promise<void> {
  while (true) {
    const pending = await getPendingNewFiles();
    // Also join a run that is finishing its cache/meta updates after removing
    // its last new: entry.
    if (inFlight) {
      await inFlight;
    } else {
      if (pending.length === 0) return;
      await startRun();
    }
    const remaining = await getPendingNewFiles();
    const attemptedIds = new Set(pending.map((file) => file.fileId));
    if (remaining.some((file) => attemptedIds.has(file.fileId))) {
      // Offline and per-file HTTP failures leave drafts intact. Retrying the
      // same failed drafts forever here held the Push lock indefinitely.
      throw new Error("Could not save new files to Drive. Local changes are kept. Check your connection and retry.");
    }
    // Files created during the previous run still get a chance to migrate.
    if (remaining.length === 0) return;
  }
}
