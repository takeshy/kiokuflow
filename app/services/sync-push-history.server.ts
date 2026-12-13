import { createDiffStr, reverseApplyDiff } from "~/utils/edit-history-diff";
import { parallelProcessSettled } from "~/utils/parallel";
import { prepareHistoryBatch, saveEditDiff } from "./edit-history.server";
import { shouldTreatAsBinaryFile } from "./sync-client-utils";
import { getSettings } from "./user-settings.server";

export interface PushHistoryEntry {
  name: string;
  mimeType: string;
  oldContent: string | null;
  newContent: string | null;
  historyDiff?: { diff: string; stats: { additions: number; deletions: number } };
}

// A later Push can now start while a conflict diff is still being appended.
// Serialize history batches for the same Drive root to keep their order and
// avoid two read-modify-write cycles replacing one another.
const pending = new Map<string, Promise<Set<string>>>();

export function savePushHistory(
  token: string, root: string, uploads: PushHistoryEntry[], verifyDiff = false,
): Promise<Set<string>> {
  const previous = pending.get(root);
  const current = (async () => {
    if (previous) await previous.catch(() => {});
    return writePushHistory(token, root, uploads, verifyDiff);
  })();
  pending.set(root, current);
  const release = () => {
    if (pending.get(root) === current) pending.delete(root);
  };
  void current.then(release, release);
  return current;
}

/** Return only confirmed writes. A conflict relies on this diff for recovery,
 * so check that reversing it really reconstructs the overwritten version. */
async function writePushHistory(
  token: string, root: string, uploads: PushHistoryEntry[], verifyDiff = false,
): Promise<Set<string>> {
  const saved = new Set<string>();
  const entries = uploads.filter(r => !shouldTreatAsBinaryFile(r.name, r.mimeType)
    && (r.historyDiff || (r.oldContent != null && r.newContent != null && r.oldContent !== r.newContent)));
  if (!entries.length) return saved;
  try {
    const [{ editHistory }, batch] = await Promise.all([
      getSettings(token, root), prepareHistoryBatch(token, root, entries.map(r => r.name)),
    ]);
    await parallelProcessSettled(entries, async entry => {
      const patch = entry.historyDiff ?? createDiffStr(entry.oldContent!, entry.newContent!, editHistory.diff.contextLines);
      if (verifyDiff && reverseApplyDiff(entry.newContent!, patch.diff) !== entry.oldContent) return;
      const written = await saveEditDiff(token, root, editHistory, {
        path: entry.name, source: "manual", ...patch,
      }, batch);
      if (written) saved.add(entry.name);
    }, 5);
  } catch {
    // Never repeat a file upload because the history folder was unavailable.
  }
  return saved;
}
