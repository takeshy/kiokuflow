import { useState, useEffect } from "react";
import { useEnterpriseSelection } from "~/contexts/EnterpriseContext";
import type { ConflictChoice } from "~/services/conflict-resolution";
import { useSync } from "~/hooks/useSync";
import { useStorageSync } from "~/hooks/useStorageSync";

/**
 * Wraps `useSync` and manages the related dialog state (conflict dialog,
 * password prompt, push-rejected dialog, and pull trigger).
 *
 * Auto-opens the conflict dialog when conflicts are detected and the
 * push-rejected dialog when sync returns the pushRejected error.
 */
export function useSyncUI() {
  // Both hooks always run (rules of hooks); each is inert on the inactive
  // mount. The selected project decides which one drives the UI.
  const projectActive = useEnterpriseSelection() !== null;
  const driveSync = useSync();
  const storageSync = useStorageSync();
  const {
    syncStatus,
    lastSyncTime,
    conflicts,
    error: syncError,
    localModifiedCount,
    remoteModifiedCount,
    push,
    pull,
    fullPull,
    clearError,
    checkRemoteChanges,
    cacheFilesByIds,
    cachingProgress,
  } = projectActive ? storageSync : driveSync;

  // Project mounts use their own per-object revision checks and cache.
  const resolveConflicts = projectActive ? async (choices: ConflictChoice[]) => {
    if (choices.some(c => c.merge)) throw new Error("Drive merge unavailable on project mounts");
    let failed = false;
    for (const { fileId, choice, isEditDelete } of choices) {
      try {
        await storageSync.resolveConflict(fileId, choice, isEditDelete);
      } catch {
        failed = true;
      }
    }
    if (failed) throw new Error("Some conflicts could not be resolved");
  } : driveSync.resolveConflicts;

  const [showConflictDialog, setShowConflictDialog] = useState(false);
  const [showPasswordPrompt, setShowPasswordPrompt] = useState(false);
  const [showPushRejected, setShowPushRejected] = useState(false);
  const [pullDialogTrigger, setPullDialogTrigger] = useState(0);

  // Auto-open conflict dialog when conflicts are detected
  useEffect(() => {
    if (syncStatus === "conflict" && conflicts.length > 0) {
      setShowConflictDialog(true);
    }
  }, [syncStatus, conflicts.length]);

  // Auto-open push rejected dialog
  useEffect(() => {
    if (syncError === "settings.sync.pushRejected") {
      setShowPushRejected(true);
    }
  }, [syncError]);

  return {
    // useSync outputs
    syncStatus,
    lastSyncTime,
    conflicts,
    syncError,
    localModifiedCount,
    remoteModifiedCount,
    push,
    pull,
    resolveConflicts,
    fullPull,
    clearError,
    checkRemoteChanges,
    cacheFilesByIds,
    cachingProgress,

    restoreFile: projectActive ? undefined : driveSync.restoreFile,

    // Dialog state
    showConflictDialog,
    setShowConflictDialog,
    showPasswordPrompt,
    setShowPasswordPrompt,
    showPushRejected,
    setShowPushRejected,
    pullDialogTrigger,
    setPullDialogTrigger,
  };
}
