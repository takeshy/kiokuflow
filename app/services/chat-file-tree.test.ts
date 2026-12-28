import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { executeWorkflowLocally } from "~/engine/local-executor";
import { parseWorkflowData } from "~/engine/parser";
import { processDriveEvent } from "~/utils/drive-file-local";
import { buildTreeFromMeta, findAncestorFolderIds } from "~/utils/file-tree-operations";
import { executeLocalDriveTool } from "./drive-tools-local";
import {
  getCachedFile, getCachedRemoteMeta, getLocalSyncMeta, queuePendingDeletion,
  setCachedRemoteMeta, setLocalSyncMeta,
} from "./indexeddb-cache";

async function setupTree(t: TestContext) {
  const events: { createdFileId?: string }[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  window.addEventListener("tree-meta-updated", e => events.push((e as CustomEvent).detail));
  const existing = { name: "existing.md", mimeType: "text/markdown", md5Checksum: "hash", modifiedTime: "before" };
  await setCachedRemoteMeta({
    id: "current", rootFolderId: "root", lastUpdatedAt: "", cachedAt: 1, files: { existing },
  });
  await setLocalSyncMeta({ id: "current", lastUpdatedAt: "", files: { existing } });
  return events;
}

async function readTree() {
  const remote = await getCachedRemoteMeta();
  assert.ok(remote);
  return buildTreeFromMeta(remote, (await getLocalSyncMeta())?.files);
}

test("parallel chat creates keep every draft visible and announce only the IDs", async t => {
  const events = await setupTree(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({ file: null }));
  const paths = Array.from({ length: 5 }, (_, i) => `notes/chat/${i}.md`);
  await Promise.all(paths.map(name => executeLocalDriveTool("create_drive_file", { name, content: name }, {
    onDriveEvent: processDriveEvent,
  })));
  const tree = await readTree();
  assert.deepEqual(findAncestorFolderIds(tree, "existing"), []);
  assert.equal(events.length, paths.length);
  for (const name of paths) {
    const id = `new:${name}`;
    assert.equal((await getCachedFile(id))?.content, name);
    assert.deepEqual(findAncestorFolderIds(tree, id), ["vfolder:notes", "vfolder:notes/chat"]);
    assert.deepEqual(events.find(event => event.createdFileId === id), { createdFileId: id });
  }
});

test("a server skill output enters the tracked tree without caching empty binary content", async t => {
  const events = await setupTree(t);
  const file = { fileId: "remote", fileName: "results/chart.png", driveRootFolderId: "root", md5Checksum: "abc", modifiedTime: "now" };
  t.mock.method(globalThis, "fetch", async () => new Response(
    `event: drive_file_created\ndata: ${JSON.stringify(file)}\n\nevent: result\ndata: {"status":"completed"}\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  ));
  const pending: Promise<void>[] = [];
  await executeWorkflowLocally(parseWorkflowData({ nodes: [{ id: "save", type: "drive-save", path: file.fileName }] }), {
    onDriveEvent: event => pending.push(processDriveEvent(event)),
    onLog: () => {},
    promptCallbacks: { promptForDialog: async () => null, promptForValue: async () => null, promptForDriveFile: async () => null },
  }, { workflowId: "skill", promptMode: "headless", executionMode: "server" });
  await Promise.all(pending);
  assert.deepEqual(events, [{ createdFileId: file.fileId }]);
  const tree = await readTree();
  assert.deepEqual(findAncestorFolderIds(tree, "existing"), []);
  assert.deepEqual(findAncestorFolderIds(tree, file.fileId), ["vfolder:results"]);
  assert.equal((await getLocalSyncMeta())?.files.remote.md5Checksum, "abc");
  assert.equal(await getCachedFile(file.fileId), undefined);
});

test("late creation events cannot restore queued deletions or cross Drive roots", async t => {
  const events = await setupTree(t);
  const file = { type: "created" as const, fileId: "deleted", fileName: "deleted.md", driveRootFolderId: "root" };
  await queuePendingDeletion({ fileId: file.fileId, fileName: file.fileName, queuedAt: 1 });
  await processDriveEvent(file);
  await processDriveEvent({ ...file, fileId: "foreign", driveRootFolderId: "other" });
  assert.deepEqual(events, []);
  assert.deepEqual(Object.keys((await getCachedRemoteMeta())!.files), ["existing"]);
  assert.deepEqual(Object.keys((await getLocalSyncMeta())!.files), ["existing"]);
});
