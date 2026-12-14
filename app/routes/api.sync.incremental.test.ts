import assert from "node:assert/strict";
import test from "node:test";
import { action, loader } from "./api.sync";
import { setTokens, commitSession } from "~/services/session.server";
import { readPushTargets } from "~/services/sync-push-targets.server";

async function args(body?: object, suffix = "") {
  const url = "https://example.test/api/sync" + suffix;
  const session = await setTokens(new Request(url), {
    accessToken: "synthetic", refreshToken: "synthetic", rootFolderId: "root", expiryTime: Date.now() + 3600_000,
  });
  const request = new Request(url, {
    method: body ? "POST" : "GET", body: JSON.stringify(body),
    headers: { Cookie: (await commitSession(session)).split(";")[0], "Content-Type": "application/json" },
  });
  return { request, params: {}, context: {} } as never;
}

const original = { name: "photo.png", mimeType: "image/png", md5Checksum: "old", modifiedTime: "before" };
const uploaded = { ...original, md5Checksum: "sent", modifiedTime: "now" };
const registry = { id: "registry", name: "_sync-meta.json", mimeType: "application/json" };
const push = {
  action: "pushFilesCompact", expectedFiles: { photo: original },
  files: [{ fileId: "photo", fileName: "photo.png", encoding: "base64", content: "YQ==" }],
};

test("compact Push revalidates one ID and merges once with verified, complete live metadata", async t => {
  const calls: string[] = [];
  const other = { ...original, name: "other.png", shared: true };
  let saved = JSON.stringify({ lastUpdatedAt: "t", files: { photo: original, other } });
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const id = url.pathname.split("/").at(-1);
    if (url.searchParams.has("q")) {
      assert.match(url.searchParams.get("q")!, /_sync-meta/);
      calls.push("find");
      return Response.json({ files: [registry] });
    }
    calls.push(init.method + " " + id);
    if (id === "photo") return Response.json({
      id, parents: ["root"], ...(init.method === "PATCH" ? uploaded : original),
    });
    assert.equal(id, "registry");
    if (init.method === "PATCH") {
      saved = String(init.body);
      return Response.json(registry);
    }
    return new Response(saved);
  });
  const result = await (await action(await args(push))).json();
  assert.deepEqual(result.remoteMeta.files.other, other);
  assert.equal(result.remoteMeta.files.photo.md5Checksum, "sent");
  assert.deepEqual(calls, ["GET photo", "PATCH photo", "find", "GET registry", "PATCH registry", "GET registry"]);
});

test("a concurrent edit blocks compact Push and returns a complete snapshot, including to legacy tabs", async t => {
  const current = { id: "photo", parents: ["root"], ...uploaded };
  const meta = { lastUpdatedAt: "t", files: { photo: uploaded } };
  const writes: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (init.method !== "GET") writes.push(input);
    const q = url.searchParams.get("q");
    if (q?.includes("name='trash'")) return Response.json({ files: [{ id: "trash" }] });
    if (q) return Response.json({ files: [q.includes("_sync-meta") ? registry : current] });
    return Response.json(url.pathname.endsWith("/registry") ? meta : current);
  });
  const result = await (await action(await args(push))).json();
  assert.deepEqual(result.skippedFileIds, ["photo"]);
  assert.deepEqual(result.remoteMeta, meta);
  const deletion = await (await action(await args({
    action: "pushFilesCompact", files: [], expectedFiles: push.expectedFiles, deleteFileIds: ["photo"],
  }))).json();
  assert.deepEqual(deletion.failedDeletionFileIds, ["photo"]);
  assert.deepEqual(deletion.remoteMeta, meta);
  const compact = await (await loader(await args(undefined, "?view=meta"))).json();
  assert.equal(compact.compactPush, true);
  assert.deepEqual(compact.remoteMeta, meta);
  assert.equal(compact.files, undefined);
  const legacy = await (await loader(await args())).json();
  assert.equal(legacy.files[0].id, "photo");
  assert.deepEqual(writes, []);
});

test("small push checks parent, trash, exclusions and 404, fails closed on read errors, and lists for bulk or full push", async t => {
  const ids: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    const id = url.pathname.split("/").at(-1)!;
    ids.push(id);
    if (url.searchParams.has("q")) return Response.json({ files: [] });
    if (id === "missing") return new Response("", { status: 404 });
    if (id === "forbidden") return new Response("", { status: 403 });
    return Response.json({ ...original, id, name: id === "excluded" ? "_sync-meta.json" : original.name,
      parents: id === "moved" ? ["other"] : id === "incomplete" ? undefined : ["root"], trashed: id === "trash" });
  });
  const keys = ["ok", "moved", "trash", "excluded", "missing"];
  const files = await readPushTargets("token", "root", [...keys, "ok"], false);
  assert.deepEqual(files.map(f => f.id), ["ok"]);
  assert.deepEqual(ids, keys);
  await assert.rejects(readPushTargets("token", "root", ["incomplete"], false), /Incomplete/);
  await assert.rejects(readPushTargets("token", "root", ["forbidden"], false), /403/);
  await readPushTargets("token", "root", [...keys, "bulk"], false);
  await readPushTargets("token", "root", ["ok"], true);
  assert.deepEqual(ids.slice(-2), ["files", "files"]);
});

test("pullDirect overlaps eight text reads, keeps binary batches bounded, and preserves order", async t => {
  let active = 0;
  let peak = 0;
  t.mock.method(globalThis, "fetch", async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return new Response("a");
  });
  const fileIds = Array.from({ length: 10 }, (_, i) => String(i));
  for (const binary of [false, true]) {
    peak = 0;
    const fileNames = Object.fromEntries(fileIds.map(id => [id, binary && id === "0" ? "a.png" : "a.md"]));
    const data = await (await action(await args({ action: "pullDirect", fileIds, fileNames }))).json();
    assert.equal(peak, binary ? 5 : 8);
    assert.deepEqual(data.files.map((file: { fileId: string }) => file.fileId), fileIds);
    assert.equal(data.files[0].content, binary ? "YQ==" : "a");
  }
});

test("missing or mismatched compact preflight cannot degrade to an unchecked Push", async t => {
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected Drive request"));
  for (const bad of [
    { ...push, expectedFiles: undefined },
    { ...push, expectedFiles: [] },
    { ...push, forceRecreate: true },
    { ...push, action: "pushFiles" },
  ]) {
    assert.equal((await action(await args(bad))).status, 400);
  }
  assert.equal(network.mock.callCount(), 0);
});
