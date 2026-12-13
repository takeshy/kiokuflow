import { md5HashString } from "kiokuflow-sync-core/hash";
import type { ConflictInfo } from "~/hooks/useSync";
import { getCachedFile } from "./indexeddb-cache-drive";
import { awaitPendingCacheSaves } from "./cache-save-queue";
import { getOriginalContentForPush } from "./edit-history-local";
import { proposeMarkdownMerge } from "./markdown-merge";

export function canMerge(c: ConflictInfo) {
  return !c.isEditDelete && !!c.remoteChecksum && /\.(?:md|markdown)$/i.test(c.fileName);
}

export async function prepareDriveMerge(c: ConflictInfo, signal: AbortSignal) {
  await awaitPendingCacheSaves();
  const { fileId, fileName } = c;
  const cached = await getCachedFile(fileId);
  if (!canMerge(c) || !cached || cached.encoding || cached.fileName !== fileName) throw new Error("Unsupported file");
  const base = c.timelineBase ?? await getOriginalContentForPush(fileId);
  if (base === null || md5HashString(base) !== cached.md5Checksum) throw new Error("Missing merge base");
  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
    });
    if (!response.ok) throw new Error("Merge request failed");
    return response.json();
  };
  const data = await post("/api/sync", { action: "pullDirect", fileIds: [fileId] });
  const file = data.files?.[0];
  if (file?.fileId !== fileId || file.encoding || typeof file.content !== "string" ||
      md5HashString(file.content) !== c.remoteChecksum) throw new Error("Remote changed");
  const local = cached.content;
  const remote: string = file.content;
  const { content, automatic } = await proposeMarkdownMerge({ base, local, remote },
    async part => (await post("/api/sync/merge", part)).merged);
  return { automatic, merge: { local, remote, content, fileName } };
}
