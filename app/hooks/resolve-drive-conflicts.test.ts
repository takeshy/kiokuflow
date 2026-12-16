import "fake-indexeddb/auto";
import { md5HashString } from "kiokuflow-sync-core/hash";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  getMergeSnapshot, replaceCachedNote, getCachedFile, getCachedRemoteMeta, getLocalSyncMeta, getLocallyModifiedFileIds, getPendingDeletions,
  listLocalConflictBackups, queuePendingDeletion, saveLocalConflictBackup, setCachedFile, setCachedRemoteMeta,
  setEditHistoryEntry, setLocalSyncMeta,
} from "~/services/indexeddb-cache-drive";
import { MAX_RESOLUTIONS, type ResolutionRequest } from "~/services/conflict-resolution";
import { resolveDriveChoices, resumeConflictHistory } from "./resolve-drive-conflicts";

function watchEvents(t: TestContext) {
  const events: string[] = [];
  const pulled: string[] = [];
  const target = new EventTarget();
  target.addEventListener("sync-complete", e => events.push(e.type));
  target.addEventListener("files-pulled", e => {
    events.push(e.type);
    pulled.push(...(e as CustomEvent).detail.fileIds);
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  return { events, pulled };
}

function entry(id: string) {
  return { name: id + ".md", mimeType: "text/plain", md5Checksum: "hash-" + id, modifiedTime: "2026-12-12T00:00:00Z" };
}

async function local(fileId: string, content = "local-" + fileId) {
  await setCachedFile({ fileId, fileName: fileId + ".md", content, md5Checksum: "old", modifiedTime: "", cachedAt: 1 });
  await setEditHistoryEntry({ fileId, filePath: fileId + ".md", diffs: [] });
}

test("send only local winners, back up both sides, preserve in-flight edits and commit only successes", async t => {
  const { events, pulled } = watchEvents(t);
  const ids = ["upload", "download", "fail", "discard", "create", "unchanged"];
  for (const id of ids) await local(id);
  const files = Object.fromEntries(ids.map(id => [id, entry(id)]));
  await setLocalSyncMeta({ id: "current", files, lastUpdatedAt: "before" });
  await setCachedRemoteMeta({ id: "current", rootFolderId: "root", files, cachedAt: 1, lastUpdatedAt: "before" });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests++;
    assert.equal(url, "/api/sync");
    const body = JSON.parse(String(init.body));
    assert.equal(body.action, "resolveBatch");
    assert.equal(body.localMeta, undefined);
    const items = body.items as ResolutionRequest[];
    assert.deepEqual(items.map(i => i.localContent), ["local-upload", undefined, undefined, undefined, "local-create"]);
    assert.ok(!String(init.body).includes("local-download"));
    const backups = await listLocalConflictBackups();
    assert.ok(backups.some(b => b.content === "local-download"));
    await local("upload", "new upload");
    await local("download", "new download");
    await local("discard", "new discard");
    const results = items.map(({ fileId }) => {
      const id = fileId === "create" ? "created" : fileId;
      const file = { ...entry(id), fileId: id, fileName: id + ".md", content: "remote-" + id };
      return {
        fileId, ok: fileId !== "fail", file: id === "discard" ? undefined : file,
        backup: id === "upload" ? { fileId, fileName: file.fileName, content: file.content } : undefined,
      };
    });
    const updated = { upload: entry("upload"), download: entry("download"), created: entry("created"),
      fail: entry("new-fail"), unchanged: entry("new-unchanged") };
    return Response.json({ results, remoteMeta: { files: updated, lastUpdatedAt: "after" } });
  });
  const done: string[] = [];
  await assert.rejects(resolveDriveChoices([
    { fileId: "upload", choice: "local" },
    { fileId: "download", choice: "remote" },
    { fileId: "fail", choice: "remote" },
    { fileId: "discard", choice: "remote", isEditDelete: true },
    { fileId: "create", choice: "local", isEditDelete: true },
  ], false, ids => done.push(...ids)), /Some conflicts/);
  assert.equal(requests, 1);
  assert.deepEqual(done, ["upload", "download", "discard", "create"]);
  assert.deepEqual(events, ["sync-complete", "files-pulled"]);
  assert.deepEqual(pulled, ["download", "discard", "created"]);
  const dirty = await getLocallyModifiedFileIds();
  assert.ok(dirty.has("upload") && dirty.has("fail") && !dirty.has("download"));
  assert.equal((await getCachedFile("upload"))?.content, "new upload");
  assert.equal((await getCachedFile("download"))?.content, "remote-download");
  assert.equal((await getCachedFile("created"))?.content, "local-create");
  assert.equal(await getCachedFile("discard"), undefined);
  assert.equal(await getCachedFile("create"), undefined);
  const stored = (await getLocalSyncMeta())!.files;
  assert.equal(stored.create, undefined);
  assert.equal(stored.discard, undefined);
  assert.equal(stored.created.md5Checksum, "hash-created");
  assert.equal(stored.unchanged.name, "unchanged.md");
  assert.equal(stored.fail.name, "fail.md");
  assert.equal((await getCachedRemoteMeta())?.files.fail.name, "new-fail.md");
  const backups = (await listLocalConflictBackups()).map(b => b.content);
  for (const text of ["remote-upload", "local-download", "new download", "local-discard", "new discard"]) {
    assert.ok(backups.includes(text), text);
  }
});

test("split large selections, publish earlier successes once even if a later request fails", async t => {
  const { events } = watchEvents(t);
  const sizes: number[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const items = JSON.parse(String(init.body)).items as ResolutionRequest[];
    sizes.push(items.length);
    if (sizes.length > 1) return new Response("failed", { status: 500 });
    return Response.json({ results: items.map(({ fileId }) => ({ fileId, ok: true })),
      remoteMeta: { files: {}, lastUpdatedAt: "after" } });
  });
  const choices = Array.from({ length: MAX_RESOLUTIONS + 1 }, (_, i) => ({
    fileId: "deleted-" + i, choice: "remote" as const, isEditDelete: true,
  }));
  await queuePendingDeletion({ fileId: choices[0].fileId, fileName: "test", queuedAt: 1 });
  const done: string[] = [];
  await assert.rejects(resolveDriveChoices(choices, true, ids => done.push(...ids)), /Failed to resolve/);
  assert.deepEqual(sizes, [MAX_RESOLUTIONS, 1]);
  assert.equal(done.length, MAX_RESOLUTIONS);
  assert.deepEqual(events, ["sync-complete", "files-pulled"]);
  assert.deepEqual(await getPendingDeletions(), []);
});

test("a blocked receipt does not hold sync, and cleans up only its own confirmed text copy", { timeout: 3000 }, async t => {
  watchEvents(t);
  const jobId = crypto.randomUUID();
  const ids = ["quick", "retain", "image"];
  for (const id of ids) await local(id);
  const other = await saveLocalConflictBackup({ fileId: "quick", fileName: "quick.md", content: "older backup" });
  const receipt = Promise.withResolvers<Response>();
  const removed = Promise.withResolvers<string[]>();
  window.addEventListener("conflict-backups-removed", e => removed.resolve((e as CustomEvent).detail));
  let checks = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "resolveHistory") {
      checks++;
      assert.deepEqual(body, { action: "resolveHistory", jobId });
      return receipt.promise;
    }
    const results = ids.map(fileId => ({
      fileId, ok: true, file: { fileId, fileName: fileId + ".md", ...entry(fileId) },
      backup: { fileId, fileName: fileId + ".md", content: fileId === "image" ? btoa("old-image") : "old-" + fileId,
        encoding: fileId === "image" ? "base64" : undefined },
    }));
    const files = Object.fromEntries(ids.map(id => [id, entry(id)]));
    return Response.json({ results, historyJobId: jobId, remoteMeta: { files, lastUpdatedAt: "after" } });
  });
  await resolveDriveChoices(ids.map(fileId => ({ fileId, choice: "local" })), false, () => {});
  assert.equal(checks, 1);
  const before = await listLocalConflictBackups();
  const temporary = before.find(b => b.content === "old-quick")!;
  assert.ok(temporary);
  await resumeConflictHistory();
  assert.equal(checks, 1);
  receipt.resolve(Response.json({ jobId, savedFileIds: ["quick", "image", "unexpected"] }));
  assert.deepEqual(await removed.promise, [temporary.id]);
  const after = await listLocalConflictBackups();
  assert.ok(!after.some(b => b.id === temporary.id));
  assert.ok(after.some(b => b.id === other));
  assert.ok(after.some(b => b.content === "old-retain"));
  assert.ok(after.some(b => b.encoding === "base64" && atob(b.content) === "old-image"));
});

test("reopening retries interrupted confirmations and never guesses success", async t => {
  watchEvents(t);
  const jobId = crypto.randomUUID();
  const id = await saveLocalConflictBackup({ fileId: "resume", fileName: "r.md", content: "before" }, jobId);
  let mode = "offline";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).jobId !== jobId || mode === "unknown") return new Response(null, { status: 404 });
    if (mode === "offline") throw new Error("offline");
    return Response.json({ jobId: mode === "wrong" ? "another" : jobId, savedFileIds: ["resume"] });
  });
  for (mode of ["offline", "unknown", "wrong", "confirmed"]) {
    await resumeConflictHistory();
    assert.equal((await listLocalConflictBackups()).some(b => b.id === id), mode !== "confirmed");
  }
});

test("merge keeps one local snapshot outside the edit log and conflict backups", async t => {
  const { pulled } = watchEvents(t);
  const fileId = "merged", fileName = "merged.md";
  const merge = { fileName, local: "left", remote: "right", content: "both" };
  const remoteChecksum = md5HashString(merge.remote);
  const choices = [{ fileId, merge, choice: "local" as const, remoteChecksum }];
  await local(fileId, "edited");
  await assert.rejects(resolveDriveChoices(choices, false, () => {}), /stale/);
  await local(fileId, merge.local);
  const files = { merged: entry(fileId) };
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { items } = JSON.parse(String(init.body));
    assert.deepEqual(items, [{ fileId, fileName, remoteChecksum, choice: "local", localContent: merge.content }]);
    const originals = (await listLocalConflictBackups()).filter(b => b.fileId === fileId);
    assert.deepEqual(originals, []);
    return Response.json({
      results: [{ fileId, ok: true, file: { fileId, fileName, ...files.merged } }],
      remoteMeta: { files, lastUpdatedAt: "after" },
    });
  });
  await resolveDriveChoices(choices, false, () => {});
  assert.equal((await getCachedFile(fileId))?.content, merge.content);
  assert.deepEqual(pulled, [fileId]);
  assert.equal((await getMergeSnapshot(fileId))?.content, merge.local);
  assert.equal((await getLocallyModifiedFileIds()).has(fileId), false);
  assert.equal((await listLocalConflictBackups()).some(b => b.fileId === fileId), false);
  merge.local = merge.content;
  merge.content = "another merge";
  await resolveDriveChoices(choices, false, () => {});
  const snapshot = await getMergeSnapshot(fileId);
  assert.equal(snapshot?.content, "both");
  assert.equal(await replaceCachedNote(fileId, fileName, "stale", snapshot!.content, () => true), false);
  assert.equal(await replaceCachedNote(fileId, fileName, merge.content, snapshot!.content, () => true), true);
  assert.equal((await getCachedFile(fileId))?.content, "both");
  assert.equal((await getLocallyModifiedFileIds()).has(fileId), true);
});
