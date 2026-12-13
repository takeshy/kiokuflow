import { createHash, randomUUID } from "node:crypto";
import { upsertDriveFileInMeta } from "kiokuflow-sync-core/sync-meta";
import {
  createFile, createFileBinary, findFilesByExactName, getFileMetadata, readFileBytes,
  updateFile, updateFileBinary, type DriveFile,
} from "./google-drive.server";
import { readRemoteSyncMetaWithFile, writeVerifiedSyncMeta } from "./sync-meta.server";
import { guessMimeType, isTextFileName, shouldTreatAsBinaryFile } from "./sync-client-utils";
import { savePushHistory, type PushHistoryEntry } from "./sync-push-history.server";
import { parallelProcessSettled } from "~/utils/parallel";
import {
  HISTORY_RESULT_TTL_MS, MAX_RESOLUTIONS, type ResolutionContent, type ResolutionRequest,
  type ResolutionResponse, type ResolutionResult,
} from "./conflict-resolution";

export function validResolutions(items: unknown): items is ResolutionRequest[] {
  return Array.isArray(items) && items.length > 0 && items.length <= MAX_RESOLUTIONS
    && items.every(item => item && typeof item.fileId === "string" && item.fileId
      && (item.choice === "remote" || (item.choice === "local" && typeof item.localContent === "string"))
      && (item.isEditDelete === undefined || typeof item.isEditDelete === "boolean")
      && (item.remoteChecksum === undefined || typeof item.remoteChecksum === "string")
      && (item.fileName === undefined || typeof item.fileName === "string")
      && (item.encoding === undefined || item.encoding === "base64"))
    && new Set(items.map(item => item.fileId)).size === items.length;
}

async function resolveFile(token: string, root: string, item: ResolutionRequest): Promise<{
  result: ResolutionResult;
  file?: DriveFile;
}> {
  const { fileId, choice, isEditDelete, localContent, encoding } = item;
  const result: ResolutionResult = { fileId, ok: true };
  let file: DriveFile;
  let download: ResolutionContent | undefined;
  if (isEditDelete) {
    if (choice === "remote") return { result };
    const name = item.fileName || fileId;
    // A previous create may have succeeded even if its response was lost.
    if ((await findFilesByExactName(token, name, root)).length) throw new Error("Drive path already exists");
    const mime = guessMimeType(name);
    file = encoding === "base64"
      ? await createFileBinary(token, name, Buffer.from(localContent!, "base64"), root, mime)
      : await createFile(token, name, localContent!, root, mime);
  } else {
    // Use the actual file for name and MIME so no preliminary registry read
    // is needed. Never overwrite a newer version than the one offered in Pull.
    file = await getFileMetadata(token, fileId);
    if (file.trashed || (file.parents && !file.parents.includes(root))
      || (choice === "local" && item.remoteChecksum && item.remoteChecksum !== file.md5Checksum)) {
      throw new Error("Drive file changed");
    }
    const bytes = await readFileBytes(token, fileId);
    if (file.md5Checksum && createHash("md5").update(bytes).digest("hex") !== file.md5Checksum) {
      throw new Error("Drive content changed during download");
    }
    const remote: ResolutionContent = shouldTreatAsBinaryFile(file.name, file.mimeType)
      ? { content: Buffer.from(bytes).toString("base64"), encoding: "base64" }
      : { content: new TextDecoder().decode(bytes) };
    if (choice === "remote") {
      download = remote;
    } else if (remote.content !== localContent || remote.encoding !== encoding) {
      result.backup = { fileId, fileName: file.name, ...remote };
      const mime = isTextFileName(file.name) ? guessMimeType(file.name) : file.mimeType;
      file = encoding === "base64"
        ? await updateFileBinary(token, fileId, Buffer.from(localContent!, "base64"), file.mimeType)
        : await updateFile(token, fileId, localContent!, mime);
    }
  }
  result.file = {
    fileId: file.id, fileName: file.name, md5Checksum: file.md5Checksum ?? "",
    modifiedTime: file.modifiedTime ?? "", ...download,
  };
  return { result, file };
}

// Only a successful receipt permits cleanup. A restart, another instance or
// an expired job leaves the browser copy intact. No file contents are cached
// here once the background write settles.
const historyJobs = new Map<string, { root: string; saved: Promise<string[]> }>();

export function conflictHistoryResult(root: string, jobId: string): Promise<string[]> | undefined {
  const job = historyJobs.get(jobId);
  return job?.root === root ? job.saved : undefined;
}

function startConflictHistory(
  token: string, root: string, items: ResolutionRequest[], results: ResolutionResult[],
): string | undefined {
  const entries: PushHistoryEntry[] = [];
  const ids = new Map<string, string>();
  for (const [index, { backup, file, fileId }] of results.entries()) {
    const item = items[index];
    if (!backup || !file || backup.encoding || item.encoding || item.localContent == null) continue;
    entries.push({
      name: backup.fileName,
      mimeType: guessMimeType(backup.fileName),
      oldContent: backup.content, newContent: item.localContent,
    });
    ids.set(backup.fileName, fileId);
  }
  if (!entries.length) return;
  const jobId = randomUUID();
  const saved = savePushHistory(token, root, entries, true)
    .then(names => Array.from(names, name => ids.get(name)!))
    .catch(() => []);
  historyJobs.set(jobId, { root, saved });
  setTimeout(() => historyJobs.delete(jobId), HISTORY_RESULT_TTL_MS).unref();
  return jobId;
}

export async function resolveDriveConflicts(
  token: string, root: string, items: ResolutionRequest[],
): Promise<ResolutionResponse> {
  const settled = await parallelProcessSettled(items, item => resolveFile(token, root, item), 5);
  const results: ResolutionResult[] = settled.map((outcome, index) => outcome.status === "fulfilled"
    ? outcome.value.result : { fileId: items[index].fileId, ok: false });
  if (!results.some(r => r.ok)) return { results, remoteMeta: null };

  // Only the registry is on the critical path. Even when verification fails
  // a completed upload still needs history and its overwritten bytes returned.
  const historyJobId = startConflictHistory(token, root, items, results);
  const response = await mergeResolutions(token, root, settled, results);
  if (historyJobId) response.historyJobId = historyJobId;
  return response;
}

async function mergeResolutions(
  token: string, root: string, settled: PromiseSettledResult<Awaited<ReturnType<typeof resolveFile>>>[],
  results: ResolutionResult[],
): Promise<ResolutionResponse> {
  try {
    // Merge only successful files into the latest registry, after all writes.
    const { meta, fileId } = await readRemoteSyncMetaWithFile(token, root);
    if (!meta) throw new Error("Missing sync metadata. Pull again.");
    let changed = false;
    for (const outcome of settled) {
      if (outcome.status !== "fulfilled") continue;
      const { result, file } = outcome.value;
      if (!file) {
        if (meta.files[result.fileId]) result.ok = false;
        continue;
      }
      const previous = meta.files[file.id];
      if (previous && previous.name === file.name && previous.mimeType === file.mimeType
        && previous.md5Checksum === file.md5Checksum && previous.modifiedTime === file.modifiedTime
        && (file.size === undefined || previous.size === file.size)) continue;
      if (previous && Date.parse(previous.modifiedTime) > Date.parse(file.modifiedTime ?? "")) {
        result.ok = false;
        continue;
      }
      upsertDriveFileInMeta(meta, file);
      changed = true;
    }
    if (changed) await writeVerifiedSyncMeta(token, root, meta, fileId);
    return { results, remoteMeta: meta };
  } catch (error) {
    // The uploads may already have replaced Drive contents. Return their
    // backups even when verification fails, without advancing any baseline.
    console.error("[sync resolve] Registry update failed", error);
    return { results: results.map(r => ({ ...r, ok: false })), remoteMeta: null };
  }
}
