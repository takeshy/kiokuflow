// Edit history manager - Drive-based persistence (called at Push time)

import crypto from "node:crypto";
import {
  readFile,
  createFile,
  updateFile,
  deleteFile,
  listFiles,
  getHistoryFolderId,
  ensureSubFolder,
} from "./google-drive.server";
import type { EditHistorySettings } from "~/types/settings";
import { createDiffStr } from "~/utils/edit-history-diff";

const EDIT_HISTORY_FOLDER = "files";

export interface EditHistoryEntry {
  id: string;
  timestamp: string;
  source: "workflow" | "propose_edit" | "manual" | "auto";
  workflowName?: string;
  model?: string;
  diff: string;
  stats: {
    additions: number;
    deletions: number;
  };
}

export interface EditHistoryFile {
  version: number;
  path: string;
  entries: EditHistoryEntry[];
}

export interface EditHistoryStats {
  totalFiles: number;
  totalEntries: number;
}

/**
 * Ensure edit-history subfolder exists under history/
 */
async function ensureEditHistoryFolderId(
  accessToken: string,
  rootFolderId: string
): Promise<string> {
  const historyFolderId = await getHistoryFolderId(accessToken, rootFolderId);
  return ensureSubFolder(accessToken, historyFolderId, EDIT_HISTORY_FOLDER);
}

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, "").substring(0, 8);
}

function pathToHistoryFileName(filePath: string): string {
  // Same escaping as Obsidian and Desktop. Escape literal % before slashes.
  return filePath.replace(/%/g, "%25").replace(/\//g, "%2F") + ".history.json";
}

/**
 * Find a file by name in the edit-history folder
 */
async function findFileByName(
  accessToken: string,
  folderId: string,
  fileName: string
): Promise<string | null> {
  const files = await listFiles(accessToken, folderId);
  const matches = files.filter(f => f.name === fileName);
  if (matches.length > 1) throw new Error("Duplicate history files");
  return matches[0]?.id ?? null;
}

interface HistoryBatch {
  folderId: string;
  ids: Map<string, string>;
  ambiguous: Set<string>;
}

/** Resolve the common history folder and its contents once per Push. */
export async function prepareHistoryBatch(token: string, root: string, paths: string[]): Promise<HistoryBatch> {
  const folderId = await ensureEditHistoryFolderId(token, root);
  const ids = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const file of await listFiles(token, folderId)) {
    if (ids.has(file.name)) ambiguous.add(file.name);
    ids.set(file.name, file.id);
  }
  // Never append to the same log concurrently within a batch.
  const seen = new Set<string>();
  for (const path of paths) {
    const name = pathToHistoryFileName(path);
    if (seen.has(name)) ambiguous.add(name);
    seen.add(name);
  }
  return { folderId, ids, ambiguous };
}

/**
 * Load history file
 */
async function loadHistoryFile(
  accessToken: string,
  historyFolderId: string,
  filePath: string,
  batch?: HistoryBatch,
): Promise<{ history: EditHistoryFile; fileId: string | null }> {
  const fileName = pathToHistoryFileName(filePath);
  if (batch?.ambiguous.has(fileName)) throw new Error("Ambiguous history path");
  const fileId = batch ? batch.ids.get(fileName) : await findFileByName(accessToken, historyFolderId, fileName);

  if (!fileId) {
    return {
      history: { version: 1, path: filePath, entries: [] },
      fileId: null,
    };
  }

  // A pre-encoding history for a/b.md may occupy the name for a-b.md.
  // Never expose, overwrite or clear another file's history.
  const history = JSON.parse(await readFile(accessToken, fileId)) as EditHistoryFile;
  if (history.version !== 1 || history.path !== filePath || !Array.isArray(history.entries)) {
    throw new Error("Invalid or mismatched history file");
  }
  return { history, fileId };
}

/**
 * Save history file
 */
async function saveHistoryFile(
  accessToken: string,
  historyFolderId: string,
  filePath: string,
  history: EditHistoryFile,
  existingFileId: string | null
): Promise<void> {
  const content = JSON.stringify(history, null, 2);
  const fileName = pathToHistoryFileName(filePath);

  if (existingFileId) {
    await updateFile(accessToken, existingFileId, content, "application/json");
  } else {
    await createFile(accessToken, fileName, content, historyFolderId, "application/json");
  }
}

// --- Public API ---

/**
 * Save an edit to Drive history (oldContent → newContent forward diff)
 */
export async function saveEdit(
  accessToken: string,
  rootFolderId: string,
  settings: EditHistorySettings,
  params: {
    path: string;
    oldContent: string;
    newContent: string;
    source: "workflow" | "propose_edit" | "manual" | "auto";
    workflowName?: string;
    model?: string;
  }
): Promise<EditHistoryEntry | null> {
  const { diff, stats } = createDiffStr(params.oldContent, params.newContent, settings.diff.contextLines);

  if (stats.additions === 0 && stats.deletions === 0) return null;

  return saveEditDiff(accessToken, rootFolderId, settings, {
    path: params.path,
    diff,
    stats,
    source: params.source,
    workflowName: params.workflowName,
    model: params.model,
  });
}

export async function saveEditDiff(
  accessToken: string,
  rootFolderId: string,
  settings: EditHistorySettings,
  params: {
    path: string;
    diff: string;
    stats: { additions: number; deletions: number };
    source: "workflow" | "propose_edit" | "manual" | "auto";
    workflowName?: string;
    model?: string;
  },
  batch?: HistoryBatch,
): Promise<EditHistoryEntry | null> {
  if (!params.diff || (params.stats.additions === 0 && params.stats.deletions === 0)) return null;
  const historyFolderId = batch?.folderId ?? await ensureEditHistoryFolderId(accessToken, rootFolderId);
  const entry: EditHistoryEntry = {
    id: generateId(),
    timestamp: new Date().toISOString(),
    source: params.source,
    workflowName: params.workflowName,
    model: params.model,
    diff: params.diff,
    stats: params.stats,
  };

  const { history, fileId: historyFileId } = await loadHistoryFile(
    accessToken,
    historyFolderId,
    params.path,
    batch,
  );

  history.entries.push(entry);

  if (settings.retention.maxEntriesPerFile > 0) {
    while (history.entries.length > settings.retention.maxEntriesPerFile) {
      history.entries.shift();
    }
  }

  await saveHistoryFile(accessToken, historyFolderId, params.path, history, historyFileId);

  return entry;
}

/**
 * Get history for a file
 */
export async function getHistory(
  accessToken: string,
  rootFolderId: string,
  filePath: string
): Promise<EditHistoryEntry[]> {
  const historyFolderId = await ensureEditHistoryFolderId(accessToken, rootFolderId);
  const { history } = await loadHistoryFile(accessToken, historyFolderId, filePath);
  return history.entries;
}

/**
 * Prune old history entries
 */
export async function prune(
  accessToken: string,
  rootFolderId: string,
  settings: EditHistorySettings
): Promise<{ deletedCount: number; remainingEntries: number; totalFiles: number }> {
  const historyFolderId = await ensureEditHistoryFolderId(accessToken, rootFolderId);
  const files = await listFiles(accessToken, historyFolderId);
  const maxAgeMs =
    settings.retention.maxAgeInDays > 0
      ? settings.retention.maxAgeInDays * 24 * 60 * 60 * 1000
      : 0;
  const now = Date.now();
  let deletedCount = 0;
  let remainingEntries = 0;
  let totalFiles = 0;

  for (const file of files) {
    if (!file.name.endsWith(".history.json")) continue;

    try {
      const content = await readFile(accessToken, file.id);
      const history = JSON.parse(content) as EditHistoryFile;
      const originalCount = history.entries.length;

      if (maxAgeMs > 0) {
        history.entries = history.entries.filter(
          (e) => now - new Date(e.timestamp).getTime() < maxAgeMs
        );
      }

      if (settings.retention.maxEntriesPerFile > 0 && history.entries.length > settings.retention.maxEntriesPerFile) {
        history.entries = history.entries.slice(-settings.retention.maxEntriesPerFile);
      }

      deletedCount += originalCount - history.entries.length;
      remainingEntries += history.entries.length;

      if (history.entries.length === 0) {
        await deleteFile(accessToken, file.id);
      } else {
        totalFiles++;
        if (history.entries.length !== originalCount) {
          await updateFile(accessToken, file.id, JSON.stringify(history, null, 2), "application/json");
        }
      }
    } catch {
      // Skip
    }
  }

  return { deletedCount, remainingEntries, totalFiles };
}

/**
 * Get statistics about edit history
 */
export async function getStats(
  accessToken: string,
  rootFolderId: string
): Promise<EditHistoryStats> {
  const historyFolderId = await ensureEditHistoryFolderId(accessToken, rootFolderId);
  const files = await listFiles(accessToken, historyFolderId);
  let totalFiles = 0;
  let totalEntries = 0;

  for (const file of files) {
    if (!file.name.endsWith(".history.json")) continue;

    try {
      totalFiles++;
      const content = await readFile(accessToken, file.id);
      const history = JSON.parse(content) as EditHistoryFile;
      totalEntries += history.entries.length;
    } catch {
      // Skip
    }
  }

  return { totalFiles, totalEntries };
}

/**
 * Clear all history for a specific file
 */
export async function clearHistory(
  accessToken: string,
  rootFolderId: string,
  filePath: string
): Promise<void> {
  const historyFolderId = await ensureEditHistoryFolderId(accessToken, rootFolderId);

  const { fileId: historyFileId } = await loadHistoryFile(accessToken, historyFolderId, filePath);
  if (historyFileId) {
    await deleteFile(accessToken, historyFileId);
  }
}
