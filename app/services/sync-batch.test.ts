import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPushBatch, commitIncrementalPull, getCachedFile, getLocalSyncMeta, getLocallyModifiedFileIds,
  getPendingDeletions, patchLocalSyncMeta, queuePendingDeletion, setCachedFile,
  setEditHistoryEntry, type CachedFile, type CachedEditHistoryEntry,
} from "./indexeddb-cache-drive";
import { preparePushBatch, uploadPushBatch } from "./sync-push-client";
import { findPendingDeletionsChangedOnRemote } from "./sync-push-guard";
import { preparePushContent } from "./edit-history-local";
import { createDiffStr, reverseApplyDiff } from "~/utils/edit-history-diff";

const file = (id: string, content = "old"): CachedFile => ({
  fileId: id, fileName: id + ".md", content, md5Checksum: "old", modifiedTime: "before", cachedAt: 1,
});
const history = (id: string, ...versions: string[]): CachedEditHistoryEntry => ({
  fileId: id, filePath: id + ".md",
  diffs: versions.slice(1).map((text, i) => ({ timestamp: "now", ...createDiffStr(versions[i], text, 3) })),
});
const entry = { name: "new.md", md5Checksum: "new", modifiedTime: "now" };
const deletion = (fileId: string, queuedAt: number) => ({ fileId, fileName: fileId, queuedAt });

test("batch preparation reads one snapshot and reconstructs an exact history diff or a revert", async t => {
  await setCachedFile(file("edited", "three"));
  await setEditHistoryEntry(history("edited", "one", "two", "three"));
  await setCachedFile(file("reverted"));
  await setEditHistoryEntry(history("reverted", "old", "temp", "old"));
  await setCachedFile({ ...file("excluded"), fileName: "_sync-meta.json" });
  await setEditHistoryEntry(history("excluded", "start", "old"));
  await setCachedFile(file("new:local"));
  const spy = t.mock.method(IDBDatabase.prototype, "transaction");
  const data = await preparePushBatch(
    new Set(["edited", "missing", "reverted", "excluded", "new:local"]), undefined, undefined,
  );
  assert.equal(spy.mock.callCount(), 1);
  assert.deepEqual(data, {
    binaryVersions: new Map(),
    filesToPush: [{
      fileId: "edited", content: "three", fileName: "edited.md", encoding: undefined,
      historyDiff: createDiffStr("one", "three", 3),
    }],
    reverted: [{ fileId: "reverted", content: "old" }],
  });
  assert.equal(reverseApplyDiff("three", data.filesToPush[0].historyDiff!.diff), "one");
  assert.equal(preparePushContent(file("missing-history")).reverted, false);
  assert.equal(preparePushContent({ ...file("binary"), encoding: "base64" }, history("binary")).reverted, false);
});

test("batch Push preserves concurrent edits, reverted files edited again and requeued deletions", async t => {
  for (const id of ["sent", "changed", "reverted-again"]) {
    await setCachedFile(file(id));
    await setEditHistoryEntry(history(id, "original", "old"));
  }
  await patchLocalSyncMeta(meta => {
    for (const id of ["gone", "requeued", "restored"]) meta.files[id] = entry;
    return true;
  }, { createIfMissing: true });
  await queuePendingDeletion(deletion("gone", 1));
  await queuePendingDeletion(deletion("requeued", 2));
  const spy = t.mock.method(IDBDatabase.prototype, "transaction");
  const cleared = await applyPushBatch([
    { fileId: "sent", content: "old", metadata: entry },
    { fileId: "changed", content: "earlier", metadata: entry },
    { fileId: "reverted-again", content: "earlier" },
  ], [deletion("gone", 1), deletion("requeued", 1), deletion("restored", 1)]);
  assert.equal(spy.mock.callCount(), 1);
  const baseline = (await getLocalSyncMeta())!.files;
  assert.equal(baseline.gone, undefined);
  assert.deepEqual(baseline.requeued, entry);
  assert.deepEqual(baseline.restored, entry);
  const remote = { requeued: { ...entry, md5Checksum: "edited-on-drive" } };
  assert.deepEqual(findPendingDeletionsChangedOnRemote(["requeued"], baseline, remote), ["requeued"]);
  assert.deepEqual([...cleared], ["sent"]);
  const dirty = await getLocallyModifiedFileIds();
  assert.ok(!dirty.has("sent") && dirty.has("changed") && dirty.has("reverted-again"));
  assert.equal((await getCachedFile("changed"))?.content, "old");
  assert.equal((await getCachedFile("changed"))?.md5Checksum, "new");
  assert.deepEqual(await getPendingDeletions(), [deletion("requeued", 2)]);
});

test("incremental Pull commits bytes and baselines atomically while protecting new edits and deletions", async t => {
  const ids = ["pull", "rename", "large", "removed", "edited-now", "edited-deleted", "keep-deletion"];
  for (const id of ids) await setCachedFile(file(id));
  await patchLocalSyncMeta(meta => {
    for (const id of ids) meta.files[id] = { md5Checksum: "old", modifiedTime: "before" };
    return true;
  }, { createIfMissing: true });
  for (const id of ["edited-now", "edited-deleted"]) await setEditHistoryEntry(history(id, "original", "old"));
  await queuePendingDeletion(deletion("keep-deletion", 3));
  await queuePendingDeletion(deletion("pull", 1));
  const spy = t.mock.method(IDBDatabase.prototype, "transaction");
  const result = await commitIncrementalPull([
    { action: "replace", fileId: "pull", entry, file: { ...file("pull", "fresh"), md5Checksum: "new" } },
    { action: "rename", fileId: "rename", entry },
    { action: "evict", fileId: "large", entry },
    { action: "register", fileId: "lazy", entry },
    { action: "remove", fileId: "removed" },
    { action: "replace", fileId: "edited-now", entry, file: file("edited-now", "remote") },
    { action: "remove", fileId: "edited-deleted" },
    { action: "evict", fileId: "keep-deletion", entry },
  ], [deletion("keep-deletion", 2), deletion("pull", 1)]);
  assert.equal(spy.mock.callCount(), 1);
  assert.deepEqual(result.conflicts, ["edited-now", "edited-deleted"]);
  assert.deepEqual(result.applied, ["pull", "rename", "large", "lazy"]);
  const meta = (await getLocalSyncMeta())!.files;
  assert.equal((await getCachedFile("pull"))?.content, "fresh");
  assert.equal((await getCachedFile("rename"))?.fileName, "new.md");
  for (const id of ["large", "lazy", "removed"]) assert.equal(await getCachedFile(id), undefined);
  for (const id of result.applied) assert.equal(meta[id].md5Checksum, "new");
  assert.equal(meta.removed, undefined);
  for (const id of [...result.conflicts, "keep-deletion"]) {
    assert.equal(meta[id].md5Checksum, "old");
    assert.equal((await getCachedFile(id))?.content, "old");
  }
  assert.equal((await getPendingDeletions()).find(d => d.fileId === "keep-deletion")?.queuedAt, 3);
  assert.ok(!(await getPendingDeletions()).some(d => d.fileId === "pull"));
});

test("push candidates use the selected project cache even if a Drive record shares its ID", async t => {
  const { setActiveProjectSelection } = await import("./active-project");
  const cache = await import("./indexeddb-cache");
  const { collectPushCandidates } = await import("~/hooks/sync-utils");
  const id = "same.md";
  await setCachedFile(file(id));
  await setEditHistoryEntry(history(id, "old", "temp", "old"));
  const ids = new Set([id]);
  assert.deepEqual(await collectPushCandidates(ids), []);
  setActiveProjectSelection({ orgId: "org", projectId: "one" });
  t.after(() => setActiveProjectSelection(null));
  await cache.setCachedFile({ ...file(id, "edited"), fileName: id });
  await cache.setEditHistoryEntry(history(id, "old", "edited"));
  assert.deepEqual(await collectPushCandidates(ids), [{ id, name: id, type: "modified" }]);
});

test("compact Push fails closed after server rollback and never retries the write", async t => {
  const expected = { ...entry, mimeType: "text/plain" };
  const meta = { lastUpdatedAt: "now", files: { edited: expected, deleted: expected, other: expected } };
  const files = [{ fileId: "edited", fileName: "new.md", content: "sent" }];
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    // Older servers only understand pushFiles, and ignore expectedFiles.
    if (body.action === "pushFiles") return Response.json({ results: [] });
    return Response.json({ error: "Invalid action" }, { status: 400 });
  });
  const signal = new AbortController().signal;
  await assert.rejects(uploadPushBatch(files, ["deleted"], null, true, signal), /Missing Push preflight/);
  await assert.rejects(uploadPushBatch(files, ["deleted"], meta, true, signal), /Invalid action.*400/);
  assert.deepEqual(requests, [{
    action: "pushFilesCompact", files, deleteFileIds: ["deleted"],
    expectedFiles: { edited: expected, deleted: expected },
  }]);
  // Preflight on a legacy server still uses the complete snapshot.
  await uploadPushBatch(files, ["deleted"], meta, false, signal);
  assert.deepEqual(requests[1], { action: "pushFiles", files, deleteFileIds: ["deleted"], remoteMeta: meta });
});
