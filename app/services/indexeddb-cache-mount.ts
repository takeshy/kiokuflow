/**
 * Project-mount implementation of the indexeddb-cache API, backed by the
 * mount-keyed storage cache (storage-cache.ts, "gemihub-storage" DB, path
 * identity). Adapted from the fork's compatibility facade.
 *
 * On a project mount, `fileId` IS the relative path. Import through
 * ./indexeddb-cache — the mount-aware dispatcher.
 */

import { asStringRecord } from "./binary-cache";
import { isEncryptedFile } from "./crypto-core";
import { getActiveProjectSelection } from "./active-project";
import {
  deleteCachedObject,
  deleteEditHistory,
  deleteLocalSyncEntry,
  getStoredObject,
  getEditHistory,
  getRemoteSyncSnapshot,
  listStoredObjectsForMount,
  listEditHistoryForMount,
  listLocalSyncEntriesForMount,
  objectPathForCachedFile,
  setCachedObject,
  setEditHistory,
  setLocalSyncEntry,
  setRemoteSyncSnapshot,
  clearMountCache,
  queueStorageDeletion,
  listPendingStorageDeletions,
  deletePendingStorageDeletion,
  listLocalConflictBackups as listStorageConflictBackups,
  deleteLocalConflictBackup as deleteStorageConflictBackup,
  type StoredObject,
} from "./storage-cache";
import type {
  CachedEditHistoryEntry,
  CachedFile,
  StoredFile,
  CachedFileTree,
  CachedRemoteMeta,
  CachedTreeNode,
  ConflictBackup,
  LocalSyncMeta,
  PendingDeletion,
} from "./indexeddb-cache-drive";
import { isMarkdownFile, parseFrontmatter } from "~/utils/frontmatter";

/**
 * The active project mountKey for this tab (see active-project.ts: per-tab
 * module state recorded by EnterpriseProvider's layout effect, before
 * descendants' passive effects run).
 */
export function activeProjectMountKey(): string | null {
  const selection = getActiveProjectSelection();
  return selection ? `gcs:${selection.orgId}/${selection.projectId}` : null;
}

/** The server-facing mount parameter for the active project, if any. */
export function activeProjectMountParam(): string | null {
  const selection = getActiveProjectSelection();
  return selection ? `project:${selection.orgId}/${selection.projectId}` : null;
}

export async function queuePendingDeletion(entry: PendingDeletion): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  await queueStorageDeletion({
    mountKey,
    objectPath: objectPathForCachedFile(mountKey, entry.fileId),
    relativePath: entry.fileId,
    queuedAt: entry.queuedAt,
  });
}

export async function getPendingDeletions(): Promise<PendingDeletion[]> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return [];
  return (await listPendingStorageDeletions(mountKey)).map((entry) => ({
    fileId: entry.relativePath,
    fileName: entry.relativePath,
    queuedAt: entry.queuedAt,
  }));
}

/** Project-mount conflict backups in the Drive-cache shape, newest first. */
export async function listLocalConflictBackups(): Promise<ConflictBackup[]> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return [];
  const backups = await listStorageConflictBackups(mountKey);
  return backups
    .map((backup) => ({
      id: backup.id,
      fileId: backup.relativePath,
      fileName: backup.relativePath,
      content: backup.content,
      ...(backup.encoding === "base64" ? { encoding: "base64" as const } : {}),
      createdAt: backup.createdAt,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteLocalConflictBackup(id: string): Promise<void> {
  await deleteStorageConflictBackup(id);
}

export async function deletePendingDeletion(fileId: string): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  await deletePendingStorageDeletion(mountKey, objectPathForCachedFile(mountKey, fileId));
}

function isoFromUpdatedAt(value: number | string | undefined): string {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && value) return value;
  return new Date().toISOString();
}

function fileNameFromPath(path: string): string {
  return path.split("/").filter(Boolean).pop() || path;
}

function addTreeFile(root: CachedTreeNode[], file: StoredFile): void {
  const path = file.fileName || file.fileId;
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return;

  let children = root;
  let currentPath = "";
  for (let i = 0; i < parts.length - 1; i += 1) {
    const name = parts[i];
    currentPath = currentPath ? `${currentPath}/${name}` : name;
    let folder = children.find((node) => node.isFolder && node.name === name);
    if (!folder) {
      folder = {
        id: currentPath,
        name,
        mimeType: "application/vnd.google-apps.folder",
        isFolder: true,
        children: [],
      };
      children.push(folder);
    }
    children = folder.children ?? [];
    folder.children = children;
  }

  const name = parts[parts.length - 1] || fileNameFromPath(path);
  children.push({
    id: file.fileId,
    name,
    mimeType: file.contentType || (file.encoding ? "application/octet-stream" : "text/plain"),
    isFolder: false,
    modifiedTime: file.modifiedTime,
  });
}

function cachedFileFromObject(obj: StoredObject): StoredFile {
  const modifiedTime = isoFromUpdatedAt(obj.cachedAt);
  const metadata = {
    fileId: obj.relativePath,
    rawContentBase64: obj.rawContentBase64,
    md5Checksum: obj.md5Hash,
    modifiedTime,
    cachedAt: obj.cachedAt,
    fileName: obj.relativePath,
    contentType: obj.contentType,
    revision: obj.revision,
    dirty: obj.dirty === true,
  };
  if (obj.encoding === "blob") {
    return { ...metadata, encoding: "blob", content: obj.content, binaryVersion: obj.binaryVersion };
  }
  const base: CachedFile = { ...metadata, content: obj.content, encoding: obj.encoding === "base64" ? "base64" : undefined };
  if (isMarkdownFile(base.fileName)) {
    const mtimeMs = new Date(modifiedTime).getTime();
    return { ...base, frontmatter: parseFrontmatter(base.content), fmParsedMtime: mtimeMs };
  }
  return base;
}

function contentTypeFromPath(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase();
  const known: Record<string, string> = {
    md: "text/markdown",
    markdown: "text/markdown",
    json: "application/json",
    yaml: "text/yaml",
    yml: "text/yaml",
    dashboard: "text/yaml",
    base: "text/yaml",
    kanban: "text/yaml",
    html: "text/html",
    htm: "text/html",
    pdf: "application/pdf",
    epub: "application/epub+zip",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
  };
  return (extension && known[extension]) || "text/plain";
}

function objectFromCachedFile(mountKey: string, file: StoredFile, existing?: StoredObject): StoredObject {
  const relativePath = file.fileName || file.fileId;
  const metadata = {
    mountKey, objectPath: objectPathForCachedFile(mountKey, file.fileId), relativePath,
    contentType: file.contentType ?? existing?.contentType ?? (file.encoding ? "application/octet-stream" : contentTypeFromPath(relativePath)),
    md5Hash: file.md5Checksum || existing?.md5Hash || "",
    revision: file.revision ?? existing?.revision ?? "0",
    cachedAt: file.cachedAt || Date.now(),
    dirty: file.dirty ?? true,
  };
  if (file.encoding === "blob") {
    return { ...metadata, encoding: "blob", content: file.content, binaryVersion: file.binaryVersion };
  }
  return {
    ...metadata, content: file.content, encoding: file.encoding ?? "utf-8",
    rawContentBase64: file.rawContentBase64,
    syncedContent: file.dirty === false ? file.content : existing?.syncedContent,
  };
}

export async function getCachedFile(fileId: string): Promise<CachedFile | undefined> {
  const file = await getStoredFile(fileId);
  return file && asStringRecord<CachedFile>(file);
}

export async function getStoredFile(fileId: string): Promise<StoredFile | undefined> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return undefined;
  const obj = await getStoredObject(mountKey, objectPathForCachedFile(mountKey, fileId));
  return obj ? cachedFileFromObject(obj) : undefined;
}

export async function setCachedFile(file: StoredFile): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) throw new Error("No active project selected");
  const objectPath = objectPathForCachedFile(mountKey, file.fileId);
  const existing = await getStoredObject(mountKey, objectPath);
  const object = objectFromCachedFile(mountKey, file, existing);
  await setCachedObject(object);
  // A clean record represents content confirmed from storage. Seed the sync
  // base at the same time so subsequent local edits are classified as toPush
  // rather than remoteOnly and retain the optimistic-concurrency revision.
  if (!object.dirty && object.revision && object.revision !== "0") {
    await setLocalSyncEntry({
      mountKey,
      objectPath: object.objectPath,
      relativePath: object.relativePath,
      md5Hash: object.md5Hash,
      revision: object.revision,
      updatedAt: object.cachedAt,
    });
  }
}

export async function renameCachedFile(fileId: string, newFileName: string): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  const cached = await getStoredFile(fileId);
  if (!cached) return;
  // On a project mount the path IS the identity, so a rename MOVES the cache
  // record to a new key. Writing the new name under the old key would leave
  // the editor's next read (and pushObject) looking at a key that no longer
  // exists — the renamed file would silently never sync.
  if (newFileName === fileId) {
    await setCachedFile({ ...cached, fileName: newFileName });
    return;
  }
  await setCachedFile({ ...cached, fileId: newFileName, fileName: newFileName });
  const oldObjectPath = objectPathForCachedFile(mountKey, fileId);
  await deleteCachedObject(mountKey, oldObjectPath);
  await deleteLocalSyncEntry(mountKey, oldObjectPath);
  const history = await getEditHistory(mountKey, fileId);
  if (history) {
    await setEditHistory({
      mountKey,
      fileId: newFileName,
      filePath: newFileName,
      diffs: history.diffs,
    });
    await deleteEditHistory(mountKey, fileId).catch(() => {});
  }
}

export async function deleteCachedFile(fileId: string): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  await deleteCachedObject(mountKey, objectPathForCachedFile(mountKey, fileId));
  await deleteEditHistory(mountKey, fileId).catch(() => {});
}

export async function getAllCachedFiles(textOnly = false): Promise<CachedFile[]> {
  const files = await getAllStoredFiles();
  if (textOnly) return files.filter((file): file is CachedFile => !file.encoding);
  return Promise.all(files.map(file => asStringRecord<CachedFile>(file)));
}

export async function getAllStoredFiles(): Promise<StoredFile[]> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return [];
  return (await listStoredObjectsForMount(mountKey)).map(cachedFileFromObject);
}

export async function getEncryptedCachedFileIds(): Promise<Set<string>> {
  const files = await getAllCachedFiles(true);
  return new Set(files.filter((file) => isEncryptedFile(file.content)).map((file) => file.fileId));
}

export async function getAllCachedFileIds(): Promise<Set<string>> {
  return new Set((await getAllStoredFiles()).map((file) => file.fileId));
}

export async function getPendingNewFiles(): Promise<CachedFile[]> {
  const drafts = (await getAllStoredFiles()).filter((file) => file.fileId.startsWith("new:"));
  return Promise.all(drafts.map(file => asStringRecord<CachedFile>(file)));
}

export async function getLocalSyncMeta(): Promise<LocalSyncMeta | undefined> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return undefined;
  const entries = await listLocalSyncEntriesForMount(mountKey);
  return {
    id: "current",
    lastUpdatedAt: new Date().toISOString(),
    files: Object.fromEntries(entries.map((entry) => [
      entry.relativePath,
      {
        md5Checksum: entry.md5Hash,
        modifiedTime: isoFromUpdatedAt(entry.updatedAt),
        name: entry.relativePath,
      },
    ])),
  };
}

export async function setLocalSyncMeta(meta: LocalSyncMeta): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  // LocalSyncMeta has no revision field. Callers typically read the meta,
  // change a few entries and write all of it back, so keep the stored GCS
  // revision whenever the content hash is unchanged — blanking it would make
  // every base look stale (e.g. queued deletions always fail their revision
  // check and Push is rejected forever).
  const existing = new Map(
    (await listLocalSyncEntriesForMount(mountKey)).map((entry) => [entry.relativePath, entry]),
  );
  for (const [fileId, entry] of Object.entries(meta.files)) {
    const prev = existing.get(fileId);
    await setLocalSyncEntry({
      mountKey,
      objectPath: objectPathForCachedFile(mountKey, fileId),
      relativePath: fileId,
      md5Hash: entry.md5Checksum,
      revision: prev && prev.md5Hash === entry.md5Checksum ? prev.revision : "",
      updatedAt: new Date(entry.modifiedTime || Date.now()).getTime(),
    });
  }
}

export async function removeLocalSyncMetaEntry(fileId: string): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  await deleteLocalSyncEntry(mountKey, objectPathForCachedFile(mountKey, fileId));
}

export async function bulkRemoveLocalSyncMetaEntries(fileIds: string[]): Promise<void> {
  await Promise.all(fileIds.map((fileId) => removeLocalSyncMetaEntry(fileId)));
}

export async function getEditHistoryForFile(fileId: string): Promise<CachedEditHistoryEntry | undefined> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return undefined;
  const record = await getEditHistory(mountKey, fileId);
  return record ? { fileId: record.fileId, filePath: record.filePath, diffs: record.diffs } : undefined;
}

export async function setEditHistoryEntry(entry: CachedEditHistoryEntry): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  await setEditHistory({ mountKey, fileId: entry.fileId, filePath: entry.filePath, diffs: entry.diffs });
}

export async function deleteEditHistoryEntry(fileId: string): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  await deleteEditHistory(mountKey, fileId);
}

export async function getLocallyModifiedFileIds(): Promise<Set<string>> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return new Set();
  return new Set((await listEditHistoryForMount(mountKey)).map((entry) => entry.fileId));
}

export async function pruneOrphanedEditHistory(keepIds: Set<string>): Promise<string[]> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return [];
  const entries = await listEditHistoryForMount(mountKey);
  const removed: string[] = [];
  for (const entry of entries) {
    if (!keepIds.has(entry.fileId) && !entry.fileId.startsWith("new:")) {
      await deleteEditHistory(mountKey, entry.fileId);
      removed.push(entry.fileId);
    }
  }
  return removed;
}

export async function getAllEditHistory(): Promise<CachedEditHistoryEntry[]> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return [];
  return (await listEditHistoryForMount(mountKey)).map((entry) => ({
    fileId: entry.fileId,
    filePath: entry.filePath,
    diffs: entry.diffs,
  }));
}

export async function clearAllEditHistory(): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  for (const entry of await listEditHistoryForMount(mountKey)) {
    await deleteEditHistory(mountKey, entry.fileId).catch(() => {});
  }
}

export async function getCachedFileTree(): Promise<CachedFileTree | undefined> {
  const files = await getAllStoredFiles();
  if (files.length === 0) return undefined;
  const items: CachedTreeNode[] = [];
  for (const file of files) addTreeFile(items, file);
  return {
    id: "current",
    rootFolderId: "gcs",
    cachedAt: Date.now(),
    items,
  };
}

// The mount tree is derived from the cache; nothing to persist or clear.
export async function setCachedFileTree(_tree: CachedFileTree): Promise<void> {}
export async function clearCachedFileTree(): Promise<void> {}

export async function getCachedRemoteMeta(): Promise<CachedRemoteMeta | undefined> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return undefined;
  const snapshot = await getRemoteSyncSnapshot(mountKey);
  if (!snapshot) return undefined;
  const pendingPaths = new Set((await listPendingStorageDeletions(mountKey)).map((entry) => entry.relativePath));
  return {
    id: "current",
    rootFolderId: "gcs",
    lastUpdatedAt: isoFromUpdatedAt(snapshot.fetchedAt),
    cachedAt: snapshot.fetchedAt,
    files: Object.fromEntries(snapshot.entries.filter((entry) => !pendingPaths.has(entry.relativePath)).map((entry) => [
      entry.relativePath,
      {
        name: entry.relativePath,
        mimeType: entry.contentType ?? "text/plain",
        md5Checksum: entry.md5Hash,
        modifiedTime: isoFromUpdatedAt(entry.updatedAt),
        size: entry.size === undefined ? undefined : String(entry.size),
      },
    ])),
  };
}

export async function setCachedRemoteMeta(meta: CachedRemoteMeta): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) throw new Error("No active project selected");
  await setRemoteSyncSnapshot({
    mountKey,
    fetchedAt: meta.cachedAt || Date.now(),
    entries: Object.entries(meta.files).map(([relativePath, entry]) => ({
      objectPath: objectPathForCachedFile(mountKey, relativePath),
      relativePath,
      md5Hash: entry.md5Checksum,
      revision: "",
      updatedAt: new Date(entry.modifiedTime || Date.now()).getTime(),
      contentType: entry.mimeType,
      size: entry.size === undefined ? undefined : Number(entry.size),
    })),
  });
}

export async function clearActiveMountCache(): Promise<void> {
  const mountKey = activeProjectMountKey();
  if (!mountKey) return;
  await clearMountCache(mountKey);
}
