import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { awaitPendingMigrations, migratePendingFiles, pendingFileTargetName } from "./pending-file-migration";
import {
  addDriveDraft, deleteCachedFile, finishDriveDraft, getCachedFile, getCachedRemoteMeta,
  getLocalSyncMeta, getPendingNewFiles, reserveDraftId, setCachedFile, setLocalSyncMeta,
} from "./indexeddb-cache-drive";

test("pending migration follows a renamed cache filename", () => {
  assert.equal(
    pendingFileTargetName({ fileId: "new:old/path.md", fileName: "new/path.md" }),
    "new/path.md",
  );
});

test("pending migration falls back to the new: id path", () => {
  assert.equal(pendingFileTargetName({ fileId: "new:notes/a.md" }), "notes/a.md");
});

test("pending lookup reads only new: records instead of cloning the entire cache", async (t) => {
  await setCachedFile({ fileId: "existing", content: "cached attachment", md5Checksum: "", modifiedTime: "", cachedAt: 1 });
  await setCachedFile({ fileId: "new:draft.md", content: "local draft", md5Checksum: "", modifiedTime: "", cachedAt: 1 });
  t.after(() => deleteCachedFile("new:draft.md"));
  const original = IDBObjectStore.prototype.getAll;
  t.mock.method(IDBObjectStore.prototype, "getAll", function (this: IDBObjectStore, query?: IDBValidKey | IDBKeyRange | null, count?: number) {
    assert.ok(query instanceof IDBKeyRange, "must not read all cached contents");
    assert.equal(query.includes("new:draft.md"), true);
    assert.equal(query.includes("existing"), false);
    assert.equal(query.includes("new;other"), false);
    return original.call(this, query, count);
  });
  assert.deepEqual((await getPendingNewFiles()).map((file) => file.fileId), ["new:draft.md"]);
});

test("failed migration ends Push waiting and keeps the draft for a later retry", async (t) => {
  t.mock.getter(globalThis, "navigator", () => ({ onLine: true }) as Navigator);
  const fileId = "new:failed.md";
  await setCachedFile({ fileId, fileName: "failed.md", content: "unsent edit", md5Checksum: "", modifiedTime: "", cachedAt: 1 });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response("Unavailable", { status: 503 });
  });
  const waiting = awaitPendingMigrations();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(Promise.race([
      waiting,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("wait did not settle")), 500); }),
    ]), /Could not save new files to Drive/);
    assert.equal(requests, 1);
    assert.equal((await getCachedFile(fileId))?.content, "unsent edit");
  } finally {
    clearTimeout(timer);
    await deleteCachedFile(fileId);
    await waiting.catch(() => {});
  }
});

test("an offline phone ends Push waiting without retrying or deleting the draft", async (t) => {
  t.mock.getter(globalThis, "navigator", () => ({ onLine: false }) as Navigator);
  const fileId = "new:offline.md";
  await setCachedFile({ fileId, content: "offline edit", md5Checksum: "", modifiedTime: "", cachedAt: 1 });
  t.after(() => deleteCachedFile(fileId));
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not send while offline"); });
  await assert.rejects(awaitPendingMigrations(), /Could not save new files to Drive/);
  assert.equal((await getCachedFile(fileId))?.content, "offline edit");
});

test("existing-file Push does not make migration requests", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("No new files to create"); });
  await awaitPendingMigrations();
});

function draft(name: string, content = "first edit") {
  return { fileId: `new:${name}`, fileName: name, content, md5Checksum: "", modifiedTime: "", cachedAt: 1 };
}

test("concurrent tree creates and Push share a single Drive file and keep edits during upload", async t => {
  t.mock.getter(globalThis, "navigator", () => ({ onLine: true }) as Navigator);
  const initial = draft("folder/note.md");
  const file = { id: "one-id", name: initial.fileName, mimeType: "text/markdown", md5Checksum: "hash", modifiedTime: "now" };
  await setLocalSyncMeta({ id: "current", files: {}, lastUpdatedAt: "" });
  const attempts = await Promise.all(["first edit", "second", "third"].map(content =>
    addDriveDraft({ ...initial, content }, "root", file.mimeType)));
  assert.deepEqual(attempts, [true, false, false]);
  assert.equal((await getCachedFile(initial.fileId))?.content, "first edit");
  assert.equal((await getCachedRemoteMeta())?.files[initial.fileId]?.name, initial.fileName);
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body.action);
    if (body.action === "reserveFileId") return Response.json({ id: file.id });
    assert.equal(body.fileId, file.id);
    if (body.action === "createPending") {
      assert.equal((await getCachedFile(initial.fileId))?.pendingRemoteFileId, file.id);
      assert.equal(body.content, "first edit");
      await setCachedFile({ ...initial, content: "" });
      return Response.json({ file });
    }
    assert.equal(body.action, "update");
    assert.equal(body.content, "");
    return Response.json({ file });
  });
  await Promise.all([migratePendingFiles(), migratePendingFiles(), awaitPendingMigrations()]);
  assert.deepEqual(sent, ["reserveFileId", "createPending", "update"]);
  assert.equal(await getCachedFile(initial.fileId), undefined);
  assert.equal((await getCachedFile(file.id))?.content, "");
  assert.equal((await getCachedRemoteMeta())?.files[initial.fileId], undefined);
  assert.equal((await getCachedRemoteMeta())?.files[file.id].name, file.name);
  assert.equal((await getLocalSyncMeta())?.files[file.id].name, file.name);
  assert.equal(await addDriveDraft(initial, "root", file.mimeType), false);
});

test("a lost create response and a failed update retry the reserved ID without deleting the draft", async t => {
  t.mock.getter(globalThis, "navigator", () => ({ onLine: true }) as Navigator);
  const initial = draft("retry.md");
  const file = { id: "retry-id", name: initial.fileName, mimeType: "text/markdown" };
  await setCachedFile(initial);
  t.after(() => deleteCachedFile(initial.fileId));
  const attempts: string[] = [];
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body.action);
    if (body.action === "reserveFileId") return Response.json({ id: file.id });
    if (body.action === "createPending") {
      attempts.push(body.fileId);
      if (attempts.length === 1) throw new Error("Drive created the file but its response was lost");
      return Response.json({ file, needsUpdate: true });
    }
    assert.equal(body.action, "update");
    assert.equal(body.content, "later edit");
    if (attempts.length === 2) return new Response(null, { status: 503 });
    return Response.json({ file });
  });
  await assert.rejects(awaitPendingMigrations(), /Local changes are kept/);
  await setCachedFile({ ...initial, content: "later edit" });
  await assert.rejects(awaitPendingMigrations(), /Local changes are kept/);
  assert.equal((await getCachedFile(initial.fileId))?.pendingRemoteFileId, file.id);
  await awaitPendingMigrations();
  assert.deepEqual(attempts, [file.id, file.id, file.id]);
  assert.deepEqual(sent, ["reserveFileId", "createPending", "createPending", "update", "createPending", "update"]);
  assert.equal((await getCachedFile(file.id))?.content, "later edit");
  assert.equal(await getCachedFile(initial.fileId), undefined);
});

test("two tabs use the same reservation and a late completion cannot remove the migrated file", async () => {
  const initial = draft("tabs.md");
  await setCachedFile(initial);
  const [first, second] = await Promise.all([reserveDraftId(initial.fileId, "first-id"), reserveDraftId(initial.fileId, "second-id")]);
  assert.equal(first?.pendingRemoteFileId, "first-id");
  assert.equal(second?.pendingRemoteFileId, "first-id");
  const file = { id: "first-id", name: initial.fileName, mimeType: "text/markdown", md5Checksum: "hash", modifiedTime: "now" };
  await setCachedFile({ ...initial, content: "changed" });
  assert.equal(await finishDriveDraft(first!, file), "changed");
  assert.equal(await finishDriveDraft((await getCachedFile(initial.fileId))!, file), "saved");
  assert.equal(await finishDriveDraft(second!, file), "migrated");
  assert.equal((await getCachedFile(file.id))?.content, "changed");
});
