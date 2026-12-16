import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { setActiveProjectSelection } from "./active-project";
import { blobContent } from "./binary-cache";
import * as drive from "./indexeddb-cache-drive";
import * as cache from "./indexeddb-cache";
import { loadMediaBlob } from "./media-cache";
import { preparePushBatch } from "./sync-push-client";
import { getStoredObject, objectPathForCachedFile, setCachedObject } from "./storage-cache";
import { pushObject } from "./storage-sync";
import { recordUploads } from "./upload-cache";

const data = new Uint8Array([0, 255, 17, 128, 1]);
const encoded = Buffer.from(data).toString("base64");
const record = (fileId: string) => ({
  fileId, fileName: fileId, content: encoded, encoding: "base64" as const,
  md5Checksum: "base", modifiedTime: "now", cachedAt: 1,
});

async function rawFiles() {
  await drive.getAllCachedFileIds();
  const request = indexedDB.open("gemihub-cache");
  return new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

test("binary pull records and uploads persist only Blob bytes and reopen offline", async t => {
  const original = globalThis.window;
  globalThis.window = new EventTarget() as Window & typeof globalThis;
  t.after(() => { globalThis.window = original; });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const file = record("image.png");
  await drive.commitIncrementalPull([{ fileId: file.fileId, action: "replace", file, entry: file }], []);
  const upload = new File([data], "audio.mp3", { type: "audio/mpeg" });
  await recordUploads([{ file: upload, uploaded: { id: upload.name, name: upload.name, mimeType: upload.type } }], null);
  await drive.setCachedFile({ ...record("movie.mp4"), ...blobContent(new Blob([data])) });
  const db = await rawFiles();
  t.after(() => db.close());
  for (const id of ["image.png", "audio.mp3", "movie.mp4"]) {
    const req = db.transaction("files").objectStore("files").get(id);
    await new Promise<void>(resolve => { req.onsuccess = () => resolve(); });
    assert.equal(req.result.encoding, "blob");
    assert.ok(req.result.content instanceof Blob);
    assert.equal(req.result.content.size, data.length);
    assert.equal(req.result.rawContentBase64, undefined);
    const blob = await loadMediaBlob(id, id, null, new AbortController().signal);
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), data);
    assert.equal((await drive.getCachedFile(id))?.content, encoded);
  }
  assert.equal((await drive.getAllCachedFiles(true)).length, 0);
});

test("legacy Base64 and large PDF entries upgrade on access and keep their role", async t => {
  const db = await rawFiles();
  t.after(() => db.close());
  const tx = db.transaction("files", "readwrite");
  tx.objectStore("files").put(record("legacy.bin"));
  tx.objectStore("files").put({ fileId: "legacy.pdf", pdfBlob: new Blob(["%PDF-1.7"]), md5Checksum: "legacy" });
  await new Promise<void>(resolve => { tx.oncomplete = () => resolve(); });
  const legacy = await drive.getStoredFile("legacy.bin");
  assert.ok(legacy?.encoding === "blob");
  assert.equal(legacy.binaryVersion, (await drive.getStoredFile("legacy.bin"))?.binaryVersion);
  assert.equal((await drive.getCachedFile("legacy.bin"))?.content, encoded);
  const preview = await drive.getStoredFile("legacy.pdf");
  assert.ok(preview?.encoding === "blob" && preview.previewOnly);
  assert.equal(await preview.content.text(), "%PDF-1.7");
  assert.equal((await drive.getAllStoredFiles()).some(item => item.fileId === "legacy.pdf"), false);
});

test("binary drafts, Push and conflict backups preserve concurrent replacements", async () => {
  await drive.setCachedFile(record("new:draft.bin"));
  const draft = await drive.reserveDraftId("new:draft.bin", "draft.bin");
  assert.equal(draft?.content, encoded);
  const remote = { id: "draft.bin", name: "draft.bin", mimeType: "application/octet-stream", md5Checksum: "first", modifiedTime: "now" };
  assert.equal(await drive.finishDriveDraft(draft!, remote), "saved");
  const id = remote.id;
  const snapshot = await drive.getCachedFile(id);
  const batch = await preparePushBatch(new Set([id]), undefined, undefined);
  assert.equal(batch.filesToPush[0].content, encoded);
  assert.equal(batch.filesToPush[0].encoding, "base64");
  const sent = { fileId: id, content: encoded, binaryVersion: batch.binaryVersions.get(id) };
  assert.ok((await drive.applyPushBatch([sent])).has(id));
  await drive.setCachedFile({ ...record(id), content: "Y2hhbmdlZA==" });
  assert.equal((await drive.applyPushBatch([sent])).size, 0);
  await drive.commitConflictResolutions([{ fileId: id, snapshot, replacement: record(id), keepLocal: false }], "now", false);
  const backup = (await drive.listLocalConflictBackups()).find(b => b.fileId === id);
  assert.equal(backup?.encoding, "base64");
  assert.equal(atob(backup!.content), "changed");
  assert.equal((await drive.getCachedFile(id))?.content, encoded);
});

test("project cache keeps Blobs through rename and preserves edits during Push", async t => {
  setActiveProjectSelection({ orgId: "blob", projectId: "test" });
  t.after(() => setActiveProjectSelection(null));
  const mountKey = "gcs:blob/test";
  const id = "renamed.wav";
  await cache.setCachedFile({ ...record("a.wav"), dirty: true, revision: "7" });
  await cache.renameCachedFile("a.wav", id);
  const path = objectPathForCachedFile(mountKey, id);
  const stored = await getStoredObject(mountKey, path);
  assert.ok(stored?.encoding === "blob");
  assert.equal(stored.syncedContent, undefined);
  assert.equal((await cache.getCachedFile(id))?.content, encoded);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.content, calls === 0 ? encoded : "AA==");
    assert.equal(body.encoding, "base64");
    if (calls++ === 0) await setCachedObject({ ...stored, ...blobContent(new Blob([new Uint8Array([0])])) });
    return Response.json({ object: { md5Hash: "new", revision: String(7 + calls) } });
  });
  const first = await pushObject("project:blob/test", mountKey, id);
  assert.equal(first.dirty, true);
  assert.equal(first.content, "AA==");
  const second = await pushObject("project:blob/test", mountKey, id);
  assert.equal(second.dirty, false);
  const after = await getStoredObject(mountKey, path);
  assert.equal(after?.encoding, "blob");
  assert.equal(after?.syncedContent, undefined);
  assert.equal(after?.revision, "9");
});
