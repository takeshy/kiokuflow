import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { md5HashString } from "kiokuflow-sync-core/hash";
import { setCachedFile } from "./indexeddb-cache-drive";
import { saveLocalEdit } from "./edit-history-local";
import { prepareDriveMerge } from "./drive-merge";

test("Drive uses the last synced version and rejects stale or encrypted input before AI", async t => {
  const base = "private\nmeeting\n";
  const local = "private\nearly meeting\n";
  const remote = "private\nmeeting today\n";
  const file = { fileId: "note", fileName: "note.md", md5Checksum: md5HashString(base), cachedAt: 1, modifiedTime: "" };
  const info = { ...file, localChecksum: file.md5Checksum, remoteChecksum: md5HashString(remote),
    localModifiedTime: "", remoteModifiedTime: "" };
  await setCachedFile({ ...file, content: base });
  await saveLocalEdit(file.fileId, file.fileName, local);
  await setCachedFile({ ...file, content: local });
  const signal = new AbortController().signal;
  let calls = 0;
  let content = remote;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/sync") return Response.json({ files: [{ fileId: file.fileId, content }] });
    assert.equal(url, "/api/sync/merge");
    calls++;
    assert.deepEqual(JSON.parse(String(init.body)), {
      base: "meeting\n", local: "early meeting\n", remote: "meeting today\n",
    });
    return Response.json({ merged: "early meeting today" });
  });
  const result = await prepareDriveMerge(info, signal);
  assert.equal(result.merge.content, "private\nearly meeting today\n");
  content = "newer";
  await assert.rejects(prepareDriveMerge(info, signal), /Remote changed/);
  content = "---\nencrypted: true\n---\nsecret";
  await assert.rejects(prepareDriveMerge({ ...info, remoteChecksum: md5HashString(content) }, signal), /Manual/);
  await assert.rejects(prepareDriveMerge({ ...info, isEditDelete: true }, signal), /Unsupported/);
  assert.equal(calls, 1);
});
