// File operations offered to MCP clients. Every path stays inside the folder
// the user chose on the consent screen.

import crypto from "node:crypto";
import { isEncryptedFile } from "kiokuflow-sync-core/crypto";
import { guessMimeType, isLargeFile, shouldTreatAsBinaryFile } from "kiokuflow-sync-core/files";
import { createFile, findFilesByExactName, getFileMetadata, readFile, updateFile, type DriveFile } from "~/services/google-drive.server";
import { getFileListFromMeta, upsertFileInMeta } from "~/services/sync-meta.server";
import { isSyncExcludedPath } from "~/services/sync-client-utils";
import { isTimelineDayPath } from "~/services/timeline-path";
import { getSettings } from "~/services/user-settings.server";
import { saveEdit } from "~/services/edit-history.server";
import { canUseRag } from "~/services/rag-access.server";
import { handleRagAction } from "~/services/sync-rag.server";
import { isRagEligible } from "~/constants/rag";
import { DEFAULT_RAG_STORE_KEY, type UserSettings } from "~/types/settings";

/** An error the model can act on. Its message is sent to the client. */
export class FileToolError extends Error {}

export interface FileScope { accessToken: string; rootFolderId: string; folder: string; clientName: string }

const MAX_LIST = 500;
const MAX_CONTENT_BYTES = 1024 * 1024;
const MAX_MATCHES = 50;
const MAX_SEARCHED_FILES = 100;

/** A clean path inside the workspace, or null. */
export function normalizePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim().replace(/^\/+|\/+$/g, "");
  // eslint-disable-next-line no-control-regex
  if (!path || path.length > 500 || /[\u0000-\u001f\u007f\\]/.test(path)) return null;
  return path.split("/").some((part) => !part.trim() || part === "." || part === "..") ? null : path;
}

/** A folder that may be shared: not one that kiokuflow keeps for itself. */
export function normalizeSharedFolder(value: unknown): string | null {
  const folder = normalizePath(value);
  return folder && !isSyncExcludedPath(`${folder}/file.md`) ? folder : null;
}

const inScope = (scope: FileScope, path: string) => path.startsWith(`${scope.folder}/`) && !isSyncExcludedPath(path);

/** Paths are given in full. A path without the folder is taken as inside it. */
function scopedPath(scope: FileScope, value: unknown): string {
  const path = normalizePath(value);
  if (!path) throw new FileToolError("The path is not valid.");
  const full = path.startsWith(`${scope.folder}/`) ? path : `${scope.folder}/${path}`;
  if (!inScope(scope, full)) throw new FileToolError("The path is not available.");
  return full;
}

const versionOf = (content: string) => crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
const isReadable = (file: DriveFile) => !shouldTreatAsBinaryFile(file.name, file.mimeType) && !isLargeFile(file.size);

async function listScoped(scope: FileScope): Promise<DriveFile[]> {
  const { files } = await getFileListFromMeta(scope.accessToken, scope.rootFolderId);
  return files.filter((file) => inScope(scope, file.name)).sort((a, b) => a.name.localeCompare(b.name));
}

/** Drive is asked again, because the list may be older than a rename or a deletion. */
async function findFile(scope: FileScope, path: string): Promise<DriveFile> {
  const matches = await findFilesByExactName(scope.accessToken, path, scope.rootFolderId);
  if (!matches.length) throw new FileToolError(`No file at ${path}. Call list_files to see what exists.`);
  if (matches.length > 1) throw new FileToolError(`Several files share the path ${path}. Resolve the duplicates in kiokuflow first.`);
  const file = await getFileMetadata(scope.accessToken, matches[0].id);
  if (file.name !== path || file.trashed) throw new FileToolError(`No file at ${path}. Call list_files to see what exists.`);
  if (!isReadable(file)) throw new FileToolError("Only text files can be read or changed.");
  return file;
}

async function readText(scope: FileScope, file: DriveFile): Promise<string> {
  const content = await readFile(scope.accessToken, file.id);
  if (isEncryptedFile(content)) throw new FileToolError("This file is encrypted. It can only be opened in kiokuflow.");
  return content;
}

export async function listFiles(scope: FileScope) {
  const files = await listScoped(scope);
  return {
    folder: scope.folder,
    files: files.slice(0, MAX_LIST).map((file) => ({ path: file.name, modified: file.modifiedTime, size: Number(file.size) || undefined })),
    ...(files.length > MAX_LIST ? { omitted: files.length - MAX_LIST } : {}),
  };
}

export async function searchFiles(scope: FileScope, query: unknown) {
  if (typeof query !== "string" || !query.trim()) throw new FileToolError("query must not be empty.");
  const needle = query.trim().toLowerCase();
  const all = await listScoped(scope);
  const readable = all.filter((file) => isReadable(file) && Number(file.size || 0) <= MAX_CONTENT_BYTES);
  const matches: { path: string; line?: number; text?: string }[] = all.filter((file) => file.name.toLowerCase().includes(needle)).map((file) => ({ path: file.name }));
  const searched = readable.slice(0, MAX_SEARCHED_FILES);
  let unreadable = 0;
  for (let i = 0; i < searched.length && matches.length < MAX_MATCHES; i += 8) {
    const batch = await Promise.all(searched.slice(i, i + 8).map(async (file) => {
      try { return { file, content: await readFile(scope.accessToken, file.id) }; } catch { unreadable++; return null; }
    }));
    for (const hit of batch) {
      if (!hit || isEncryptedFile(hit.content)) continue;
      hit.content.split("\n").forEach((text, index) => {
        if (text.toLowerCase().includes(needle)) matches.push({ path: hit.file.name, line: index + 1, text: text.trim().slice(0, 300) });
      });
    }
  }
  return {
    matches: matches.slice(0, MAX_MATCHES),
    ...(matches.length > MAX_MATCHES ? { more: true } : {}),
    ...(readable.length - searched.length + unreadable ? { notSearched: readable.length - searched.length + unreadable } : {}),
  };
}

export async function readScopedFile(scope: FileScope, pathValue: unknown) {
  const path = scopedPath(scope, pathValue);
  const content = await readText(scope, await findFile(scope, path));
  if (Buffer.byteLength(content) > MAX_CONTENT_BYTES) throw new FileToolError("The file is larger than 1 MB.");
  return { path, version: versionOf(content), content };
}

export async function createScopedFile(scope: FileScope, pathValue: unknown, content: unknown) {
  const path = scopedPath(scope, pathValue);
  checkWritable(path, content);
  return serially(scope.rootFolderId, async () => {
    if ((await findFilesByExactName(scope.accessToken, path, scope.rootFolderId)).length) {
      throw new FileToolError(`${path} already exists. Read it and use edit_file.`);
    }
    const file = await createFile(scope.accessToken, path, content, scope.rootFolderId, guessMimeType(path));
    return { path, version: versionOf(content), ...await recordWrite(scope, file) };
  });
}

export async function editScopedFile(scope: FileScope, pathValue: unknown, version: unknown, edits: unknown) {
  const path = scopedPath(scope, pathValue);
  if (typeof version !== "string" || !version) throw new FileToolError("version is required. Read the file first.");
  if (!Array.isArray(edits) || !edits.length || edits.length > 100) throw new FileToolError("edits must be a list of 1 to 100 replacements.");
  return serially(scope.rootFolderId, async () => {
    const file = await findFile(scope, path);
    const before = await readText(scope, file);
    if (versionOf(before) !== version) {
      throw new FileToolError("The file changed after you read it. Nothing was written. Read it again and redo the edit on the new text.");
    }
    // Bytes that are not UTF-8 were already replaced while reading.
    if (before.includes("\uFFFD")) throw new FileToolError("This file is not plain UTF-8 text. It can only be changed in kiokuflow.");
    const after = applyEdits(before, edits);
    checkWritable(path, after);
    if (after === before) return { path, version, changed: false };
    // Drive has no conditional write, so a change in this short gap can still
    // be overwritten. It stays in the history kept by Drive.
    const updated = await updateFile(scope.accessToken, file.id, after, file.mimeType);
    return { path, version: versionOf(after), changed: true, ...await recordWrite(scope, updated, { before, after }) };
  });
}

export function applyEdits(content: string, edits: unknown[]): string {
  return edits.reduce<string>((text, edit, index) => {
    const { old_text: from, new_text: to } = (edit ?? {}) as { old_text?: unknown; new_text?: unknown };
    if (typeof from !== "string" || !from || typeof to !== "string") throw new FileToolError(`Edit ${index + 1} needs old_text and new_text.`);
    const at = text.indexOf(from);
    if (at < 0) throw new FileToolError(`Edit ${index + 1}: old_text was not found. Nothing was written.`);
    if (text.indexOf(from, at + 1) >= 0) throw new FileToolError(`Edit ${index + 1}: old_text appears more than once. Include more of the text around it. Nothing was written.`);
    return text.slice(0, at) + to + text.slice(at + from.length);
  }, content);
}

function checkWritable(path: string, content: unknown): asserts content is string {
  if (typeof content !== "string") throw new FileToolError("content must be text.");
  if (Buffer.byteLength(content) > MAX_CONTENT_BYTES) throw new FileToolError("The text is larger than 1 MB.");
  if (shouldTreatAsBinaryFile(path, guessMimeType(path))) throw new FileToolError("Only text files can be written.");
  if (isTimelineDayPath(path)) throw new FileToolError("Timeline files can only be changed in kiokuflow.");
  if (isEncryptedFile(content)) throw new FileToolError("Encrypted content can only be written in kiokuflow.");
}

/**
 * Everything kiokuflow keeps about a file besides the file. The file itself is
 * already saved, so a failure here becomes a warning and never an error.
 */
async function recordWrite(scope: FileScope, file: DriveFile, change?: { before: string; after: string }) {
  const { accessToken, rootFolderId } = scope;
  const warnings: string[] = [];
  const attempt = async (warning: string, work: () => Promise<unknown>) => {
    try { await work(); } catch { warnings.push(warning); }
  };
  await attempt("kiokuflow will list the change after its next sync.", () => upsertFileInMeta(accessToken, rootFolderId, file));
  // Settings are written back whole, so they are read again and not from the cache.
  const settings = await getSettings(accessToken, rootFolderId, { fresh: true }).catch(() => null);
  if (change) await attempt("The edit history was not saved.", async () => {
    if (!settings) throw new Error("No settings");
    await saveEdit(accessToken, rootFolderId, settings.editHistory, {
      path: file.name, oldContent: change.before, newContent: change.after, source: "propose_edit", model: `MCP: ${scope.clientName}`,
    });
  });
  await attempt("Semantic search in kiokuflow may show the old text until the index is synced.", async () => {
    if (!settings) throw new Error("No settings");
    await markForRag(scope, settings, file.name);
  });
  return warnings.length ? { warning: `The file was saved. ${warnings.join(" ")}` } : {};
}

/**
 * Registering a file needs the user's AI key, which only a browser session has.
 * With automatic registration on, the file is marked as pending, and the retry
 * that follows the next Push registers it.
 */
async function markForRag(scope: FileScope, settings: UserSettings, fileName: string) {
  if (!settings.ragRegistrationOnPush || !isRagEligible(fileName) || !await canUseRag(scope.rootFolderId)) return;
  const known = settings.ragSettings[DEFAULT_RAG_STORE_KEY]?.files?.[fileName];
  if (known?.status === "pending") return;
  // The document ID is kept, so that the retry replaces the old text.
  const ragFileInfo = { checksum: "", uploadedAt: Date.now(), fileId: known?.fileId ?? null, status: "pending" as const };
  await handleRagAction("ragSave", { updates: [{ fileName, ragFileInfo }], storeName: "" }, {
    validTokens: { accessToken: scope.accessToken, rootFolderId: scope.rootFolderId }, jsonWithCookie: Response.json,
  });
}

const queues = new Map<string, Promise<unknown>>();

/**
 * Writes to one workspace run one at a time on this server. They share
 * _sync-meta.json and settings.json, which are read, changed and written whole.
 */
async function serially<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => {});
  queues.set(key, settled);
  try {
    return await next;
  } finally {
    if (queues.get(key) === settled) queues.delete(key);
  }
}
