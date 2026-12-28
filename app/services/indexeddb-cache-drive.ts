// Drive-mount IndexedDB cache implementation ("gemihub-cache" DB, fileId
// identity). Import through ./indexeddb-cache — the mount-aware dispatcher —
// unless the caller is Drive-specific by design.
// Uses a singleton DB connection for performance.

import { asBlobRecord, asStringRecord, sameCachedContent, type BlobRecord } from "./binary-cache";
import { appendRestoreDiff, createDiffStr } from "~/utils/edit-history-diff";
import { isEncryptedFile } from "./crypto-core";
import type { FileSyncMeta } from "./sync-diff";
import { HISTORY_RESULT_TTL_MS } from "./conflict-resolution";
import { parseFrontmatter, isMarkdownFile } from "~/utils/frontmatter";

const DB_NAME = "gemihub-cache";
const DB_VERSION = 10;

// --- Store types ---

export interface CachedFile {
  fileId: string; // primary key
  content: string;
  rawContentBase64?: string;
  md5Checksum: string;
  modifiedTime: string;
  cachedAt: number;
  fileName?: string;
  encoding?: "base64"; // String-based APIs and legacy cache records
  binaryVersion?: string;
  previewOnly?: boolean;
  /** Drive ID reserved before the first upload. Reuse for every attempt. */
  pendingRemoteFileId?: string;
  frontmatter?: Record<string, unknown>; // parsed frontmatter for .md files
  fmParsedMtime?: number; // epoch ms of the modifiedTime when frontmatter was parsed
  /** Mount-cache fields (unused on the Drive mount, where they stay undefined). */
  contentType?: string;
  revision?: string;
  dirty?: boolean;
}

export type StoredFile = CachedFile | BlobRecord<CachedFile>;

// Large PDF previews from the previous cache format use a separate Blob field.
type LegacyPdf = Pick<CachedFile, "fileId" | "fileName" | "cachedAt" | "md5Checksum" | "modifiedTime"> & { pdfBlob: Blob };

function normalizeFile(file: StoredFile | LegacyPdf): StoredFile {
  if (!("pdfBlob" in file)) return file;
  const { pdfBlob, ...metadata } = file;
  return { ...metadata, content: pdfBlob, encoding: "blob", binaryVersion: crypto.randomUUID(), previewOnly: true };
}

export interface LocalSyncMeta {
  id: "current"; // primary key (fixed key, always 1 record)
  lastUpdatedAt: string;
  files: Record<string, { md5Checksum: string; modifiedTime: string; name?: string; size?: string }>;
}

export interface EditHistoryDiff {
  timestamp: string;
  diff: string;
  stats: { additions: number; deletions: number };
}

export interface CachedEditHistoryEntry {
  fileId: string; // primary key (one entry per file)
  filePath: string;
  diffs: EditHistoryDiff[];
}

export interface CachedTreeNode {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  modifiedTime?: string;
  children?: CachedTreeNode[];
}

export interface CachedFileTree {
  id: "current"; // primary key (fixed key, always 1 record)
  rootFolderId: string;
  items: CachedTreeNode[];
  cachedAt: number;
}

export interface CachedRemoteMeta {
  id: "current"; // primary key (fixed key, always 1 record)
  rootFolderId: string;
  lastUpdatedAt: string;
  // Mirrors the remote `_sync-meta.json` entries — reuse the shared shape so
  // fields added there (publicPath, …) cannot silently drop out of the cache.
  files: Record<string, FileSyncMeta>;
  cachedAt: number;
}

export interface CachedLoaderData {
  id: "current"; // primary key (fixed key, always 1 record)
  settings: unknown; // UserSettings — stored as opaque JSON to avoid circular import
  hasGeminiApiKey: boolean;
  hasEncryptedApiKey: boolean;
  rootFolderId: string;
  cachedAt: number;
}

export interface ConflictBackup {
  id: string;
  fileId: string;
  fileName: string;
  content: string;
  encoding?: "base64";
  createdAt: number;
}

export interface PendingDeletion {
  fileId: string;
  fileName: string;
  queuedAt: number;
}

export interface GoogleCalendarMonthCache {
  monthKey: string;
  fetchedAt: number;
  events: Array<{
    id?: string;
    summary?: string;
    description?: string;
    start?: string;
    end?: string;
    location?: string;
    htmlLink?: string;
  }>;
}

// --- Singleton DB connection ---

let dbPromise: Promise<IDBDatabase> | null = null;

function getDB(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB not available"));
  }

  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      if (!db.objectStoreNames.contains("files")) {
        db.createObjectStore("files", { keyPath: "fileId" });
      }

      if (!db.objectStoreNames.contains("syncMeta")) {
        db.createObjectStore("syncMeta", { keyPath: "id" });
      }

      if (!db.objectStoreNames.contains("editHistory")) {
        db.createObjectStore("editHistory", { keyPath: "fileId" });
      }

      if (!db.objectStoreNames.contains("fileTree")) {
        db.createObjectStore("fileTree", { keyPath: "id" });
      }

      if (!db.objectStoreNames.contains("remoteMeta")) {
        db.createObjectStore("remoteMeta", { keyPath: "id" });
      }

      if (!db.objectStoreNames.contains("loaderData")) {
        db.createObjectStore("loaderData", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("mergeSnapshots")) {
        db.createObjectStore("mergeSnapshots", { keyPath: "fileId" });
      }
      if (!db.objectStoreNames.contains("conflictBackups")) {
        db.createObjectStore("conflictBackups", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("pendingDeletions")) {
        db.createObjectStore("pendingDeletions", { keyPath: "fileId" });
      }
      if (!db.objectStoreNames.contains("googleCalendarMonths")) {
        db.createObjectStore("googleCalendarMonths", { keyPath: "monthKey" });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      // If the connection is unexpectedly closed, reset the singleton
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });

  return dbPromise;
}

// --- pending soft deletions (drained by the next incremental Push) ---

export async function queuePendingDeletion(entry: PendingDeletion): Promise<void> {
  const db = await getDB();
  await txPut(db, "pendingDeletions", entry);
}

export async function getPendingDeletions(): Promise<PendingDeletion[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await getDB();
  return txGetAll<PendingDeletion>(db, "pendingDeletions");
}

export async function deletePendingDeletion(fileId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await getDB();
  await txDelete(db, "pendingDeletions", fileId);
}

export async function getGoogleCalendarMonthCache(monthKey: string): Promise<GoogleCalendarMonthCache | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  const db = await getDB();
  return txGet<GoogleCalendarMonthCache>(db, "googleCalendarMonths", monthKey);
}

export async function setGoogleCalendarMonthCache(entry: GoogleCalendarMonthCache): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await getDB();
  await txPut(db, "googleCalendarMonths", entry);
}

function txGet<T>(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function txPut<T>(
  db: IDBDatabase,
  storeName: string,
  value: T
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    store.put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
  });
}

function txDelete(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
  });
}

function txGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}


// --- files store ---

export async function getStoredFile(fileId: string): Promise<StoredFile | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const db = await getDB();
    const file = await txGet<StoredFile | LegacyPdf>(db, "files", fileId);
    if (!file) return undefined;
    if ("pdfBlob" in file || file.encoding === "base64") {
      // Re-read before upgrading so a concurrent edit, rename or deletion wins.
      const tx = db.transaction("files", "readwrite");
      const store = tx.objectStore("files");
      const request = store.get(fileId);
      return await new Promise<StoredFile | undefined>(resolve => {
        let current: StoredFile | undefined;
        request.onsuccess = () => {
          if (!request.result) return;
          current = normalizeFile(request.result);
          try {
            const upgraded = asBlobRecord<CachedFile>(current);
            if (upgraded !== request.result) store.put(upgraded);
            current = upgraded;
          } catch { /* Leave invalid legacy data for the viewer to recover. */ }
        };
        tx.oncomplete = () => resolve(current);
        tx.onabort = () => resolve(normalizeFile(file));
      });
    }
    return file;
  } catch {
    return undefined;
  }
}

export async function getCachedFile(fileId: string): Promise<CachedFile | undefined> {
  const file = await getStoredFile(fileId);
  return file && asStringRecord<CachedFile>(file);
}

export async function setCachedFile(file: StoredFile): Promise<void> {
  if (typeof indexedDB === "undefined") return;

  const db = await getDB();
  if (!file.fileId.startsWith("new:")) return txPut(db, "files", fileForStorage(file));
  // Editors save new snapshots while an upload is pending. Preserve the ID
  // even when a save began before the reservation transaction committed.
  const tx = db.transaction("files", "readwrite");
  const files = tx.objectStore("files");
  const request = files.get(file.fileId);
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      const reserved = (request.result as CachedFile | undefined)?.pendingRemoteFileId;
      files.put(fileForStorage(reserved ? { ...file, pendingRemoteFileId: reserved } : file));
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Draft save aborted"));
  });
}

/** A tree refresh or another tab may have created this path since the dialog opened. */
export async function addDriveDraft(file: CachedFile & { fileName: string }, rootFolderId: string, mimeType: string): Promise<boolean> {
  const db = await getDB();
  const tx = db.transaction(["files", "remoteMeta"], "readwrite");
  const files = tx.objectStore("files");
  const remote = tx.objectStore("remoteMeta");
  const existing = files.getKey(file.fileId);
  const request = remote.get("current");
  return new Promise((resolve, reject) => {
    let added = false;
    request.onsuccess = () => {
      const now = new Date().toISOString();
      const meta: CachedRemoteMeta = request.result ?? { id: "current", rootFolderId, files: {}, lastUpdatedAt: now, cachedAt: Date.now() };
      if (meta.rootFolderId && meta.rootFolderId !== rootFolderId) return;
      if (existing.result || Object.values(meta.files).some(entry => entry.name === file.fileName)) return;
      files.add(fileForStorage(file));
      meta.files[file.fileId] = { name: file.fileName, mimeType, md5Checksum: "", createdTime: now, modifiedTime: now };
      remote.put(meta);
      added = true;
    };
    tx.oncomplete = () => resolve(added);
    tx.onabort = () => reject(tx.error ?? new Error("Draft creation aborted"));
  });
}

/** Track a file already committed by a server tool without queuing another upload. */
export async function registerCreatedDriveFile(rootFolderId: string, fileId: string, entry: FileSyncMeta): Promise<boolean> {
  const db = await getDB();
  const tx = db.transaction(["remoteMeta", "syncMeta", "pendingDeletions"], "readwrite");
  const remote = tx.objectStore("remoteMeta");
  const local = tx.objectStore("syncMeta");
  const remoteRequest = remote.get("current");
  const localRequest = local.get("current");
  const deletion = tx.objectStore("pendingDeletions").getKey(fileId);
  return new Promise((resolve, reject) => {
    let registered = false;
    deletion.onsuccess = () => {
      const meta: CachedRemoteMeta = remoteRequest.result ?? {
        id: "current", rootFolderId, files: {}, lastUpdatedAt: "", cachedAt: Date.now(),
      };
      if (deletion.result !== undefined || (meta.rootFolderId && meta.rootFolderId !== rootFolderId)) return;
      if (!meta.files[fileId]) {
        meta.files[fileId] = entry;
        remote.put(meta);
      }
      // Creating a partial baseline would hide every other file on first sync.
      const sync: LocalSyncMeta | undefined = localRequest.result;
      if (sync && !sync.files[fileId]) {
        const { name, md5Checksum, modifiedTime, size } = meta.files[fileId];
        sync.files[fileId] = { name, md5Checksum, modifiedTime, size };
        local.put(sync);
      }
      registered = true;
    };
    tx.oncomplete = () => resolve(registered);
    tx.onabort = () => reject(tx.error ?? new Error("Drive file registration aborted"));
  });
}

/** Pick one reserved ID across tabs without replacing edits made during the request. */
export async function reserveDraftId(fileId: string, proposedId: string): Promise<CachedFile | undefined> {
  const db = await getDB();
  const tx = db.transaction("files", "readwrite");
  const files = tx.objectStore("files");
  const request = files.get(fileId);
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      const draft: CachedFile | undefined = request.result;
      if (draft && !draft.pendingRemoteFileId) {
        draft.pendingRemoteFileId = proposedId;
        files.put(draft);
      }
    };
    tx.oncomplete = () => resolve(request.result && asStringRecord<CachedFile>(request.result));
    tx.onabort = () => reject(tx.error ?? new Error("Draft reservation aborted"));
  });
}

/** Do not remove the placeholder until its content and both indexes can be swapped together. */
export async function finishDriveDraft(draft: CachedFile, file: FileSyncMeta & { id: string }): Promise<"saved" | "changed" | "removed" | "migrated"> {
  const db = await getDB();
  const tx = db.transaction(["files", "editHistory", "remoteMeta", "syncMeta"], "readwrite");
  const files = tx.objectStore("files");
  const remote = tx.objectStore("remoteMeta");
  const local = tx.objectStore("syncMeta");
  const source = files.get(draft.fileId);
  const target = files.getKey(file.id);
  const remoteRequest = remote.get("current");
  const localRequest = local.get("current");
  return new Promise((resolve, reject) => {
    let result: "saved" | "changed" | "removed" | "migrated" = "changed";
    localRequest.onsuccess = () => {
      const current: StoredFile | undefined = source.result;
      if (!current || current.pendingRemoteFileId !== file.id) {
        result = target.result ? "migrated" : "removed";
        return;
      }
      if (!sameCachedContent(current, draft) || current.fileName !== draft.fileName) return;
      const { id, ...entry } = file;
      files.put(fileForStorage({
        ...current, fileId: id, fileName: entry.name, pendingRemoteFileId: undefined,
        md5Checksum: entry.md5Checksum, modifiedTime: entry.modifiedTime, cachedAt: Date.now(),
      }));
      files.delete(draft.fileId);
      tx.objectStore("editHistory").delete(draft.fileId);
      const meta: CachedRemoteMeta | undefined = remoteRequest.result;
      if (meta) {
        delete meta.files[draft.fileId];
        meta.files[id] = entry;
        remote.put(meta);
      }
      const sync: LocalSyncMeta | undefined = localRequest.result;
      if (sync) {
        delete sync.files[draft.fileId];
        sync.files[id] = { name: entry.name, md5Checksum: entry.md5Checksum, modifiedTime: entry.modifiedTime, size: entry.size };
        local.put(sync);
      }
      result = "saved";
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("Draft migration aborted"));
  });
}

function fileForStorage(file: StoredFile): StoredFile {
  if (file.encoding) return asBlobRecord<CachedFile>(file);
  // Frontmatter write hook (§4.2): when a .md file is cached, parse its
  // frontmatter and store it on the same record. Skip if already parsed
  // for this mtime (avoids redundant YAML parsing on cache hits).
  let toStore: CachedFile = file;
  if (isMarkdownFile(file.fileName) && file.content !== undefined) {
    const mtimeMs = file.modifiedTime
      ? new Date(file.modifiedTime).getTime()
      : file.cachedAt;
    if (file.frontmatter === undefined || file.fmParsedMtime !== mtimeMs) {
      toStore = { ...file, frontmatter: parseFrontmatter(file.content), fmParsedMtime: mtimeMs };
    }
  }

  return toStore;
}

export async function renameCachedFile(
  fileId: string,
  newFileName: string
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    const file = await txGet<StoredFile | LegacyPdf>(db, "files", fileId);
    if (file) {
      file.fileName = newFileName;
      await txPut(db, "files", fileForStorage(normalizeFile(file)));
    }
    const entry = await txGet<CachedEditHistoryEntry>(
      db,
      "editHistory",
      fileId
    );
    if (entry) {
      entry.filePath = newFileName;
      await txPut(db, "editHistory", entry);
    }
  } catch {
    // ignore
  }
}

export async function deleteCachedFile(fileId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    await txDelete(db, "files", fileId);
  } catch {
    // ignore
  }
}

export async function saveLocalConflictBackup(
  backup: Omit<ConflictBackup, "id" | "createdAt">,
  historyJobId?: string,
): Promise<string> {
  const db = await getDB();
  const createdAt = Date.now();
  // Encode the receipt reference in the key so reopening the tab only needs
  // a range of recent keys, never the contents of potentially large backups.
  const id = historyJobId && !backup.encoding
    ? `history:${createdAt}:${historyJobId}:${backup.fileId}`
    : `${createdAt}-${crypto.randomUUID()}`;
  await txPut(db, "conflictBackups", asBlobRecord<ConflictBackup>({ ...backup, id, createdAt }));
  return id;
}

export async function pendingConflictBackups(): Promise<Map<string, Map<string, string>>> {
  const db = await getDB();
  const range = IDBKeyRange.bound(`history:${Date.now() - HISTORY_RESULT_TTL_MS}:`, "history:\uffff");
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const req = db.transaction("conflictBackups").objectStore("conflictBackups").getAllKeys(range);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const jobs = new Map<string, Map<string, string>>();
  for (const key of keys) {
    const match = /^history:\d+:([^:]+):(.+)$/.exec(String(key));
    if (!match) continue;
    const [, jobId, fileId] = match;
    const backups = jobs.get(jobId) ?? new Map<string, string>();
    backups.set(fileId, String(key));
    jobs.set(jobId, backups);
  }
  return jobs;
}

/** Browser-local conflict backups, newest first. */
export async function listLocalConflictBackups(): Promise<ConflictBackup[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const db = await getDB();
    const stored = await txGetAll<ConflictBackup | BlobRecord<ConflictBackup>>(db, "conflictBackups");
    const backups = await Promise.all(stored.map(backup => asStringRecord<ConflictBackup>(backup)));
    return backups.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function deleteLocalConflictBackup(id: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await getDB();
  await txDelete(db, "conflictBackups", id);
}

export async function getAllStoredFiles(): Promise<StoredFile[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const db = await getDB();
    // Bulk text searches and Full Push must never materialize or upload previews.
    const files = await txGetAll<StoredFile | LegacyPdf>(db, "files");
    return files.map(normalizeFile).filter(file => !file.previewOnly);
  } catch {
    return [];
  }
}

export async function getAllCachedFiles(textOnly = false): Promise<CachedFile[]> {
  const files = await getAllStoredFiles();
  if (textOnly) return files.filter((file): file is CachedFile => !file.encoding);
  return Promise.all(files.map(file => asStringRecord<CachedFile>(file)));
}

export async function getEncryptedCachedFileIds(): Promise<Set<string>> {
  if (typeof indexedDB === "undefined") return new Set();
  try {
    const files = await getAllCachedFiles(true);
    const encrypted = new Set<string>();
    for (const f of files) {
      if (f.content && isEncryptedFile(f.content)) {
        encrypted.add(f.fileId);
      }
    }
    return encrypted;
  } catch {
    return new Set();
  }
}

export async function getAllCachedFileIds(): Promise<Set<string>> {
  if (typeof indexedDB === "undefined") return new Set();
  try {
    const db = await getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("files", "readonly");
      const store = tx.objectStore("files");
      const req = store.getAllKeys();
      req.onsuccess = () => resolve(new Set(req.result.map(String)));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return new Set();
  }
}

export async function getPendingNewFiles(): Promise<CachedFile[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await getDB();
  return new Promise((resolve, reject) => {
    // Push calls this even when only existing notes were edited. Reading the
    // whole cache also clones every cached image/PDF into memory on phones.
    const tx = db.transaction("files", "readonly");
    const req = tx.objectStore("files").getAll(IDBKeyRange.bound("new:", "new;", false, true));
    req.onsuccess = () => resolve(Promise.all(req.result.map(file => asStringRecord<CachedFile>(file))));
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

// --- syncMeta store ---

export async function getLocalSyncMeta(): Promise<LocalSyncMeta | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const db = await getDB();
    return await txGet<LocalSyncMeta>(db, "syncMeta", "current");
  } catch {
    return undefined;
  }
}

export async function setLocalSyncMeta(meta: LocalSyncMeta): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await getDB();
  await txPut(db, "syncMeta", meta);
}

// Keep only the last successful merge's local input, independent of the
// unsynced edit log. Replaying it as a diff would corrupt the sync baseline.
export interface MergeSnapshot {
  fileId: string;
  content: string;
  createdAt: number;
}

export async function getMergeSnapshot(fileId: string) {
  return txGet<MergeSnapshot>(await getDB(), "mergeSnapshots", fileId);
}

export interface ResolvedCacheChange {
  fileId: string;
  snapshot?: CachedFile;
  // No replacement means accept a remote deletion.
  replacement?: CachedFile;
  keepLocal: boolean;
  merged?: boolean;
  size?: string;
}

/** Advance only successful baselines. Re-read each file inside the same
 * transaction as the replacement, backup and dirty-marker changes. */
export async function commitConflictResolutions(
  changes: ResolvedCacheChange[], lastUpdatedAt: string, cancelDeletion: boolean,
): Promise<void> {
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["syncMeta", "files", "editHistory", "conflictBackups", "mergeSnapshots", "pendingDeletions"], "readwrite");
    const files = tx.objectStore("files");
    const history = tx.objectStore("editHistory");
    const sync = tx.objectStore("syncMeta");
    const baseline = sync.get("current");
    baseline.onsuccess = () => {
      const meta: LocalSyncMeta = baseline.result ?? { id: "current", files: {} };
      meta.lastUpdatedAt = lastUpdatedAt;
      for (const { fileId, replacement, snapshot, keepLocal, merged, size } of changes) {
        if (merged && snapshot && replacement && snapshot.content !== replacement.content) {
          tx.objectStore("mergeSnapshots").put({
            fileId, content: snapshot.content, createdAt: Date.now(),
          } satisfies MergeSnapshot);
        }
        if (cancelDeletion) tx.objectStore("pendingDeletions").delete(fileId);
        if (replacement?.fileId !== fileId) delete meta.files[fileId];
        if (replacement) {
          const { md5Checksum, modifiedTime, fileName } = replacement;
          meta.files[replacement.fileId] = { name: fileName, md5Checksum, modifiedTime, size };
        }
        const read = files.get(fileId);
        read.onsuccess = () => {
          const latest: StoredFile | undefined = read.result && normalizeFile(read.result);
          const edited = latest && !sameCachedContent(latest, snapshot);
          if (keepLocal && replacement?.fileId === fileId) {
            // Like applyPushedFileMetadata, keep edits made during the upload dirty.
            if (merged && latest && !edited) files.put(fileForStorage(replacement));
            else if (latest) files.put({ ...latest, md5Checksum: replacement.md5Checksum,
              modifiedTime: replacement.modifiedTime, cachedAt: replacement.cachedAt });
            if (!edited && latest) history.delete(fileId);
            return;
          }
          if (edited) {
            const createdAt = Date.now();
            tx.objectStore("conflictBackups").put({
              id: createdAt + "-" + crypto.randomUUID(), createdAt, fileId,
              fileName: latest.fileName || fileId, content: latest.content, encoding: latest.encoding,
            });
          }
          if (replacement?.fileId !== fileId) files.delete(fileId);
          if (replacement) files.put(fileForStorage(replacement));
          history.delete(fileId);
        };
      }
      sync.put(meta);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Conflict resolution transaction aborted"));
  });
}

/** Commit the authoritative Drive baseline and retire only deletions that
 * predate this Full Pull. Another tab can queue a new deletion mid-download. */
export async function commitFullPull(meta: LocalSyncMeta, pending: PendingDeletion[]): Promise<void> {
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["syncMeta", "editHistory", "pendingDeletions"], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Full Pull transaction aborted"));
    tx.objectStore("syncMeta").put(meta);
    tx.objectStore("editHistory").clear();
    const store = tx.objectStore("pendingDeletions");
    for (const { fileId, queuedAt } of pending) {
      const request = store.get(fileId);
      request.onsuccess = () => {
        if (request.result?.queuedAt === queuedAt) store.delete(fileId);
      };
    }
  });
}

/**
 * Read-modify-write LocalSyncMeta inside a single readwrite transaction.
 *
 * Long-running flows (pull, background polling) used to read the meta at the
 * start, await network/cache work, then write the whole snapshot back — any
 * entry written in between (pending-file migration, tree file creation) was
 * silently lost. `mutate` runs synchronously against the *current* stored
 * value and returns true when the meta changed. When no meta exists yet an
 * empty one is created only if `createIfMissing` is set.
 */
export async function patchLocalSyncMeta(
  mutate: (meta: LocalSyncMeta) => boolean,
  options: { createIfMissing?: boolean } = {},
): Promise<LocalSyncMeta | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("syncMeta", "readwrite");
    const store = tx.objectStore("syncMeta");
    let result: LocalSyncMeta | undefined;
    const req = store.get("current");
    req.onsuccess = () => {
      let meta = req.result as LocalSyncMeta | undefined;
      if (!meta) {
        if (!options.createIfMissing) return;
        meta = { id: "current", lastUpdatedAt: new Date().toISOString(), files: {} };
      }
      let changed = false;
      try {
        changed = mutate(meta);
      } catch (err) {
        tx.abort();
        reject(err);
        return;
      }
      result = meta;
      if (changed) {
        meta.lastUpdatedAt = new Date().toISOString();
        store.put(meta);
      }
    };
    req.onerror = () => tx.abort();
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export async function removeLocalSyncMetaEntry(fileId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const meta = await getLocalSyncMeta();
    if (!meta || !meta.files[fileId]) return;
    delete meta.files[fileId];
    await setLocalSyncMeta(meta);
  } catch {
    // ignore
  }
}

export async function bulkRemoveLocalSyncMetaEntries(fileIds: string[]): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const meta = await getLocalSyncMeta();
    if (!meta) return;
    let changed = false;
    for (const fid of fileIds) {
      if (meta.files[fid]) {
        delete meta.files[fid];
        changed = true;
      }
    }
    if (changed) await setLocalSyncMeta(meta);
  } catch {
    // ignore
  }
}

// --- editHistory store ---

export async function getEditHistoryForFile(
  fileId: string
): Promise<CachedEditHistoryEntry | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const db = await getDB();
    return await txGet<CachedEditHistoryEntry>(db, "editHistory", fileId);
  } catch {
    return undefined;
  }
}

export async function setEditHistoryEntry(
  entry: CachedEditHistoryEntry
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await getDB();
  await txPut(db, "editHistory", entry);
}

export async function deleteEditHistoryEntry(fileId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    await txDelete(db, "editHistory", fileId);
  } catch {
    // ignore
  }
}

// Read only requested records in one snapshot. Pull needs just checksums,
// so avoid retaining all the cached file bodies for a large download.
export async function readSyncFiles<T>(
  ids: Iterable<string>, select: (file: StoredFile, history?: CachedEditHistoryEntry) => T,
  includeHistory = false,
): Promise<Map<string, T>> {
  const results = new Map<string, T>();
  const keys = [...new Set(ids)];
  if (!keys.length || typeof indexedDB === "undefined") return results;
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(includeHistory ? ["files", "editHistory"] : ["files"], "readonly");
    tx.oncomplete = () => resolve(results);
    tx.onabort = () => reject(tx.error ?? new Error("Sync snapshot aborted"));
    for (const id of keys) {
      const file = tx.objectStore("files").get(id);
      const history = includeHistory ? tx.objectStore("editHistory").get(id) : undefined;
      // Requests are processed in order, so both results are ready here.
      (history ?? file).onsuccess = () => {
        // Previews participate in checksum reads, never in editable push batches.
        if (!file.result) return;
        const stored = normalizeFile(file.result);
        if (includeHistory && stored.previewOnly) return;
        results.set(id, select(stored, history?.result));
      };
    }
  });
}

type PushCompletion = {
  binaryVersion?: string;
  fileId: string;
  content: string;
  // A reverted file only needs its dirty marker cleared.
  metadata?: { md5Checksum: string; modifiedTime: string };
};

export async function applyPushBatch(
  changes: PushCompletion[], deletions: PendingDeletion[] = [],
): Promise<Set<string>> {
  const matched = new Set<string>();
  if ((!changes.length && !deletions.length) || typeof indexedDB === "undefined") return matched;
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const stores = ["files", "editHistory", "pendingDeletions"];
    if (deletions.length) stores.push("syncMeta");
    const tx = db.transaction(stores, "readwrite");
    const files = tx.objectStore("files");
    const history = tx.objectStore("editHistory");
    const pending = tx.objectStore("pendingDeletions");
    tx.oncomplete = () => resolve(matched);
    tx.onabort = () => reject(tx.error ?? new Error("Push transaction aborted"));
    if (deletions.length) {
      const completed: string[] = [];
      for (const { fileId, queuedAt } of deletions) {
        const request = pending.get(fileId);
        request.onsuccess = () => {
          if (request.result?.queuedAt !== queuedAt) return;
          pending.delete(fileId);
          completed.push(fileId);
        };
      }
      // This read runs after all reservation checks in the same transaction.
      // Restored and requeued files still need their baseline for conflict checks.
      const sync = tx.objectStore("syncMeta");
      const baseline = sync.get("current");
      baseline.onsuccess = () => {
        const meta = baseline.result as LocalSyncMeta | undefined;
        if (!meta || !completed.length) return;
        for (const id of completed) delete meta.files[id];
        sync.put(meta);
      };
    }
    for (const { fileId, content, metadata, binaryVersion } of changes) {
      const request = files.get(fileId);
      request.onsuccess = () => {
        const cached = request.result as StoredFile | undefined;
        if (!cached) return;
        if (metadata) files.put(fileForStorage({ ...cached, md5Checksum: metadata.md5Checksum,
          modifiedTime: metadata.modifiedTime, cachedAt: Date.now() }));
        if (cached.encoding === "blob" ? cached.binaryVersion === binaryVersion : cached.content === content) {
          matched.add(fileId);
          history.delete(fileId);
        }
      };
    }
  });
}

export async function applyPushedFileMetadata(
  fileId: string, content: string, metadata: { md5Checksum: string; modifiedTime: string },
): Promise<boolean> {
  return (await applyPushBatch([{ fileId, content, metadata }])).has(fileId);
}

type PullEntry = LocalSyncMeta["files"][string];
export type PullChange = { fileId: string } & (
  | { action: "remove" }
  | { action: "replace"; entry: PullEntry; file: CachedFile }
  | { action: "register" | "rename" | "evict"; entry: PullEntry }
);

// Only clean files reach this stage. Recheck inside the write transaction so
// edits made during download keep both their bytes and their old baseline.
export async function commitIncrementalPull(changes: PullChange[], pending: PendingDeletion[]) {
  const conflicts: string[] = [];
  const applied: string[] = [];
  if (!changes.length) return { conflicts, applied };
  const queuedAt = new Map(pending.map(d => [d.fileId, d.queuedAt]));
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["files", "editHistory", "pendingDeletions", "syncMeta"], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Pull transaction aborted"));
    const files = tx.objectStore("files");
    const history = tx.objectStore("editHistory");
    const deletions = tx.objectStore("pendingDeletions");
    const sync = tx.objectStore("syncMeta");
    const baseline = sync.get("current");
    baseline.onsuccess = () => {
      const meta: LocalSyncMeta = baseline.result ?? { id: "current", files: {} };
      let remaining = changes.length;
      for (const change of changes) {
        const { fileId } = change;
        const dirty = history.getKey(fileId);
        const deletion = deletions.get(fileId);
        deletion.onsuccess = () => {
          if (dirty.result !== undefined) {
            conflicts.push(fileId);
          } else if (!deletion.result || deletion.result.queuedAt === queuedAt.get(fileId)) {
            if (change.action === "remove") {
              files.delete(fileId);
              delete meta.files[fileId];
            } else {
              if (deletion.result) deletions.delete(fileId);
              if (change.action === "replace") files.put(fileForStorage(change.file));
              if (change.action === "evict") files.delete(fileId);
              if (change.action === "rename") {
                const read = files.get(fileId);
                read.onsuccess = () => {
                  const name = change.entry.name;
                  if (read.result && name && read.result.fileName !== name) {
                    files.put(fileForStorage({ ...normalizeFile(read.result), fileName: name }));
                  }
                };
              }
              meta.files[fileId] = change.entry;
              applied.push(fileId);
            }
          }
          if (--remaining === 0) {
            meta.lastUpdatedAt = new Date().toISOString();
            sync.put(meta);
          }
        };
      }
    };
  });
  return { conflicts, applied };
}

export async function getLocallyModifiedFileIds(): Promise<Set<string>> {
  if (typeof indexedDB === "undefined") return new Set();
  try {
    const db = await getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("editHistory", "readonly");
      const store = tx.objectStore("editHistory");
      const req = store.getAllKeys();
      req.onsuccess = () => resolve(new Set(req.result.map(String)));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return new Set();
  }
}

/**
 * Delete editHistory entries whose fileId is not in `keepIds`.
 * Used to prune orphaned entries left behind when a file was deleted from
 * both localMeta and remoteMeta but its editHistory entry survived.
 * `new:`-prefixed entries are always kept — they belong to files awaiting
 * Drive migration and may not yet appear in either meta.
 * Returns the list of pruned fileIds.
 */
export async function pruneOrphanedEditHistory(keepIds: Set<string>): Promise<string[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const db = await getDB();
    const allKeys = await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction("editHistory", "readonly");
      const req = tx.objectStore("editHistory").getAllKeys();
      req.onsuccess = () => resolve(req.result.map(String));
      req.onerror = () => reject(req.error);
    });
    const toDelete = allKeys.filter((k) => !keepIds.has(k) && !k.startsWith("new:"));
    if (toDelete.length === 0) return [];
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction("editHistory", "readwrite");
      const store = tx.objectStore("editHistory");
      for (const k of toDelete) store.delete(k);
      tx.oncomplete = () => resolve(toDelete);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return [];
  }
}

export async function getAllEditHistory(): Promise<CachedEditHistoryEntry[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const db = await getDB();
    return await txGetAll<CachedEditHistoryEntry>(db, "editHistory");
  } catch {
    return [];
  }
}

export async function clearAllEditHistory(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await getDB();
  const tx = db.transaction("editHistory", "readwrite");
  tx.objectStore("editHistory").clear();
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// --- fileTree store ---

export async function getCachedFileTree(): Promise<CachedFileTree | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const db = await getDB();
    return await txGet<CachedFileTree>(db, "fileTree", "current");
  } catch {
    return undefined;
  }
}

export async function setCachedFileTree(tree: CachedFileTree): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    await txPut(db, "fileTree", tree);
  } catch {
    // ignore
  }
}

export async function clearCachedFileTree(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    await txDelete(db, "fileTree", "current");
  } catch {
    // ignore
  }
}

// --- remoteMeta store ---

export async function getCachedRemoteMeta(): Promise<CachedRemoteMeta | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const db = await getDB();
    return await txGet<CachedRemoteMeta>(db, "remoteMeta", "current");
  } catch {
    return undefined;
  }
}

export async function setCachedRemoteMeta(meta: CachedRemoteMeta): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    await txPut(db, "remoteMeta", meta);
  } catch {
    // ignore
  }
}

// --- loaderData store ---

export async function getCachedLoaderData(): Promise<CachedLoaderData | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const db = await getDB();
    return await txGet<CachedLoaderData>(db, "loaderData", "current");
  } catch {
    return undefined;
  }
}

export async function setCachedLoaderData(entry: CachedLoaderData): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    await txPut(db, "loaderData", entry);
  } catch {
    // ignore
  }
}

// --- clearAll ---

export async function clearAllCache(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await getDB();
    const tx = db.transaction(
      ["files", "syncMeta", "editHistory", "fileTree", "remoteMeta", "loaderData", "conflictBackups", "mergeSnapshots", "googleCalendarMonths"],
      "readwrite"
    );
    tx.objectStore("files").clear();
    tx.objectStore("syncMeta").clear();
    tx.objectStore("editHistory").clear();
    tx.objectStore("fileTree").clear();
    tx.objectStore("remoteMeta").clear();
    tx.objectStore("loaderData").clear();
    tx.objectStore("conflictBackups").clear();
    tx.objectStore("mergeSnapshots").clear();
    tx.objectStore("googleCalendarMonths").clear();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

/** Apply a synchronized snapshot only if the local content and account still match. */
export async function applyTimelineSnapshotCAS(input: {
  file: CachedFile;
  rootFolderId: string;
  expectedFileId?: string;
  expectedContent?: string;
  expectedTargetContent?: string;
  remoteContent: string;
}): Promise<boolean> {
  const db = await getDB();
  const diff = createDiffStr(input.remoteContent, input.file.content, 3);
  const timestamp = new Date().toISOString();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["files", "editHistory", "remoteMeta", "syncMeta"], "readwrite");
    const files = tx.objectStore("files");
    const history = tx.objectStore("editHistory");
    let matched = false;
    const account = tx.objectStore("remoteMeta").get("current");
    account.onsuccess = () => {
      const meta = account.result as CachedRemoteMeta | undefined;
      if (meta && meta.rootFolderId !== input.rootFolderId) return;
      const id = input.expectedFileId ?? input.file.fileId;
      const request = files.get(id);
      request.onsuccess = () => {
        const current = request.result as CachedFile | undefined;
        if (current?.content !== input.expectedContent) return;
        const placeholder = files.get(`new:${input.file.fileName}`);
        placeholder.onsuccess = () => {
          if (placeholder.result && id !== `new:${input.file.fileName}`) return;
          const target = files.get(input.file.fileId);
          target.onsuccess = () => {
            if (id !== input.file.fileId && (target.result as CachedFile | undefined)?.content !== input.expectedTargetContent) return;
            matched = true;
            if (id !== input.file.fileId) { files.delete(id); history.delete(id); }
            files.put({ ...input.file, frontmatter: parseFrontmatter(input.file.content), fmParsedMtime: Date.parse(input.file.modifiedTime) });
            if (input.file.content === input.remoteContent) history.delete(input.file.fileId);
            else history.put({ fileId: input.file.fileId, filePath: input.file.fileName ?? "", diffs: [{ timestamp, diff: diff.diff, stats: diff.stats }] } satisfies CachedEditHistoryEntry);
            const fileMeta = { name: input.file.fileName ?? "", mimeType: "text/markdown", md5Checksum: input.file.md5Checksum, modifiedTime: input.file.modifiedTime };
            const remoteFiles = { ...meta?.files };
            if (id !== input.file.fileId) delete remoteFiles[id];
            tx.objectStore("remoteMeta").put({ ...(meta ?? { id: "current", rootFolderId: input.rootFolderId, lastUpdatedAt: timestamp, files: {}, cachedAt: Date.now() }), files: { ...remoteFiles, [input.file.fileId]: fileMeta } });
            const local = tx.objectStore("syncMeta").get("current");
            local.onsuccess = () => {
              const sync = local.result as LocalSyncMeta | undefined;
              const next = { ...(sync ?? { id: "current", lastUpdatedAt: timestamp, files: {} }), files: { ...sync?.files } };
              if (id !== input.file.fileId) delete next.files[id];
              next.files[input.file.fileId] = fileMeta;
              tx.objectStore("syncMeta").put(next);
            };
          };
        };
      };
    };
    tx.oncomplete = () => resolve(matched);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Timeline cache transaction aborted"));
  });
}

/** Commit a Live note and its undo history together, against the file the call inspected. */
export async function commitLiveNote(input: {
  rootFolderId: string; path: string; existingId?: string; expectedCache?: string;
  previous: string; content: string; checkScope: () => void;
}): Promise<string> {
  const db = await getDB();
  const fileId = input.existingId ?? `new:${input.path}`;
  const tx = db.transaction(["files", "remoteMeta", "editHistory"], "readwrite");
  const files = tx.objectStore("files"), metas = tx.objectStore("remoteMeta"), histories = tx.objectStore("editHistory");
  const metaRequest = metas.get("current"), fileRequest = files.get(fileId), historyRequest = histories.get(fileId);
  return new Promise((resolve, reject) => {
    historyRequest.onsuccess = () => {
      try {
        input.checkScope();
        const meta: CachedRemoteMeta | undefined = metaRequest.result;
        const cached: CachedFile | undefined = fileRequest.result;
        const history: CachedEditHistoryEntry | undefined = historyRequest.result;
        if (!meta || meta.rootFolderId !== input.rootFolderId) throw new Error("Workspace changed.");
        const matches = Object.entries(meta.files).filter(([, file]) => file.name === input.path);
        if (input.existingId ? matches.length !== 1 || matches[0][0] !== fileId : matches.length > 0) {
          throw new Error("The note already exists or changed. Check its path.");
        }
        if (cached?.content !== input.expectedCache || cached?.encoding === "base64") throw new Error("The note changed. Try again.");
        const now = new Date().toISOString();
        files.put({ ...cached, fileId, fileName: input.path, content: input.content, rawContentBase64: undefined,
          md5Checksum: cached?.md5Checksum ?? meta.files[fileId]?.md5Checksum ?? "", modifiedTime: now, cachedAt: Date.now(),
          frontmatter: parseFrontmatter(input.content), fmParsedMtime: Date.parse(now) } satisfies CachedFile);
        histories.put({ fileId, filePath: input.path, diffs: appendRestoreDiff(history?.diffs ?? [], input.previous, input.content, now) });
        if (!input.existingId) {
          meta.files[fileId] = { name: input.path, mimeType: "text/markdown", md5Checksum: "", modifiedTime: now, createdTime: now };
          metas.put(meta);
        }
      } catch (error) { tx.abort(); reject(error); }
    };
    tx.oncomplete = () => resolve(fileId);
    tx.onabort = () => reject(tx.error ?? new Error("Note write cancelled"));
  });
}

/** Commit a cache-only text replacement and its undo record together. */
export async function replaceCachedNote(
  fileId: string, path: string, before: string, content: string, canWrite: () => boolean,
): Promise<boolean> {
  const db = await getDB();
  const tx = db.transaction(["files", "editHistory"], "readwrite");
  const files = tx.objectStore("files"), histories = tx.objectStore("editHistory");
  const fileRequest = files.get(fileId), historyRequest = histories.get(fileId);
  return new Promise((resolve, reject) => {
    let changed = false;
    historyRequest.onsuccess = () => {
      const cached: CachedFile | undefined = fileRequest.result;
      if (!cached || cached.content !== before || cached.encoding || cached.pendingRemoteFileId ||
          (cached.fileName && cached.fileName !== path && cached.fileName !== path.split("/").pop()) || !canWrite()) return;
      const now = new Date();
      const history: CachedEditHistoryEntry | undefined = historyRequest.result;
      histories.put({ fileId, filePath: path, diffs: appendRestoreDiff(history?.diffs ?? [], before, content, now.toISOString()) });
      files.put({ ...cached, content, fileName: path, rawContentBase64: undefined, cachedAt: now.getTime(),
        frontmatter: parseFrontmatter(content), fmParsedMtime: undefined });
      changed = true;
    };
    tx.oncomplete = () => resolve(changed);
    tx.onabort = () => reject(tx.error ?? new Error("Note update cancelled"));
  });
}
