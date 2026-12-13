import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { type TestContext } from "node:test";
import { reverseApplyDiff } from "~/utils/edit-history-diff";
import { conflictHistoryResult, resolveDriveConflicts, validResolutions } from "./conflict-resolution.server";
import { MAX_RESOLUTIONS } from "./conflict-resolution";
import type { SyncMeta } from "./sync-diff";

function metadata(id: string, content: string | Buffer = id) {
  return {
    id, name: id + ".md", mimeType: "text/markdown", modifiedTime: "2026-12-13T00:00:00Z",
    md5Checksum: createHash("md5").update(content).digest("hex"),
  };
}

function mockDrive(t: TestContext, ids: string[], names: Record<string, [string, string]> = {}) {
  const fileName = (id: string) => (names[id]?.[0] ?? id) + ".md";
  const meta: SyncMeta = {
    lastUpdatedAt: "before",
    files: Object.fromEntries(ids.map(id => [id, metadata(id)])),
  };
  const stats = { lookups: 0, reads: 0, writes: 0, active: 0, peak: 0, requests: 0, overwrite: false };
  const history = new Map<string, string>();
  const delayed = Promise.withResolvers<void>();
  const uploads = new Map<string, string | Uint8Array>();
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const id = url.pathname.split("/").at(-1)!;
    stats.requests++;
    const q = url.searchParams.get("q") ?? "";
    if (q.includes("name='history'")) return Response.json({ files: [{ id: "history" }] });
    if (q.includes("name='files'")) return Response.json({ files: [{ id: "edit" }] });
    if (q.includes("'edit' in parents")) {
      return Response.json({ files: ids.map(name => ({ id: "log-" + name, name: (names[name]?.[1] ?? name) + ".md.history.json" })) });
    }
    if (id.startsWith("log-")) {
      const name = id.slice(4);
      if (init.method === "PATCH") {
        if (name === "slow") await delayed.promise;
        if (name === "history-fails") return new Response("denied", { status: 403 });
        history.set(name, JSON.parse(String(init.body)).entries.at(-1).diff);
        return Response.json({ id });
      }
      return Response.json({ version: 1, path: fileName(name), entries: [] });
    }
    if (url.searchParams.has("q")) {
      if (!url.searchParams.get("q")!.includes("_sync-meta.json")) return Response.json({ files: [] });
      stats.lookups++;
      return Response.json({ files: [{ id: "registry", name: "_sync-meta.json", mimeType: "application/json" }] });
    }
    if (id === "registry") {
      if (init.method === "PATCH") {
        stats.writes++;
        Object.assign(meta, JSON.parse(String(init.body)));
        return Response.json({ id });
      }
      stats.reads++;
      return Response.json(stats.overwrite && stats.writes ? { ...meta, files: {} } : meta);
    }
    stats.active++;
    stats.peak = Math.max(stats.peak, stats.active);
    await new Promise(resolve => setImmediate(resolve));
    stats.active--;
    if (init.method === "POST") return Response.json(metadata("recreated"));
    if (init.method === "PATCH") {
      uploads.set(id, init.body as string | Uint8Array);
      return Response.json({ ...metadata(id, Buffer.from(init.body as Uint8Array)), name: fileName(id) });
    }
    if (id === "failed") return new Response("unavailable", { status: 404 });
    if (url.searchParams.has("alt")) {
      if (id === "binary") return new Response(Uint8Array.of(0, 255));
      return new Response(id === "raced" ? "changed" : id);
    }
    if (id === "binary") return Response.json({ ...metadata(id, Buffer.from([0, 255])), name: "a.png", mimeType: "image/png" });
    return Response.json({ ...metadata(id), name: fileName(id) });
  });
  return { meta, stats, uploads, history, delayed };
}

test("Drive history keeps slashes, hyphens and literal percent escapes distinct", async t => {
  const names: Record<string, [string, string]> = {
    nested: ["a/b", "a%2Fb"], flat: ["a-b", "a-b"], literal: ["a%2Fb", "a%252Fb"],
  };
  const ids = Object.keys(names);
  const { history } = mockDrive(t, ids, names);
  const { historyJobId } = await resolveDriveConflicts("token", "encoding-test-root",
    ids.map(fileId => ({ fileId, choice: "local", localContent: "updated" })));
  assert.deepEqual((await conflictHistoryResult("encoding-test-root", historyJobId!))?.sort(), ids.sort());
  assert.deepEqual(ids.map(id => reverseApplyDiff("updated", history.get(id)!)), ids);
});

test("ten current remote winners share one registry read and never write", async t => {
  const ids = Array.from({ length: 10 }, (_, i) => "doc" + i);
  const { stats, uploads } = mockDrive(t, ids);
  const { results, remoteMeta, historyJobId } = await resolveDriveConflicts("token", "root", ids.map(fileId => ({ fileId, choice: "remote" })));
  assert.equal(historyJobId, undefined);
  assert.deepEqual(results.map(r => r.file?.content), ids);
  assert.equal(remoteMeta?.lastUpdatedAt, "before");
  assert.equal(stats.requests, 22);
  assert.equal(stats.peak, 5);
  assert.equal(stats.writes, 0);
  assert.equal(uploads.size, 0);
});

test("ten local winners share a verified write, store history and preserve unrelated and public entries", async t => {
  const ids = Array.from({ length: 10 }, (_, i) => "doc" + i);
  const { stats, meta, history } = mockDrive(t, [...ids, "other"]);
  meta.files.doc0.publicPath = "/public/doc0";
  const { results, remoteMeta, historyJobId } = await resolveDriveConflicts("token", "root",
    ids.map(fileId => ({ fileId, choice: "local", localContent: "updated" })));
  assert.ok(results.every(r => r.ok));
  assert.deepEqual(results.map(r => r.backup?.content), ids);
  assert.deepEqual((await conflictHistoryResult("root", historyJobId!))?.sort(), ids);
  assert.deepEqual(ids.map(id => reverseApplyDiff("updated", history.get(id)!)), ids);
  assert.equal(remoteMeta?.files.doc0.publicPath, "/public/doc0");
  assert.equal(remoteMeta?.files.other.name, "other.md");
  // 34 for files + registry, 4 for settings/folders/list, 20 for ten existing histories.
  assert.equal(stats.requests, 58);
  assert.equal(stats.lookups, 1);
  assert.equal(stats.writes, 1);
  assert.equal(stats.reads, 2);
  assert.equal(stats.peak, 5);
});

test("mixed results isolate failures, reject changed bytes and preserve binary backups and recreated ids", async t => {
  const { uploads, stats } = mockDrive(t, ["failed", "binary", "raced", "stale"]);
  const { results, remoteMeta } = await resolveDriveConflicts("token", "root", [
    { fileId: "failed", choice: "remote" },
    { fileId: "binary", choice: "local", encoding: "base64", localContent: "/wA=" },
    { fileId: "gone", choice: "remote", isEditDelete: true },
    { fileId: "old", choice: "local", isEditDelete: true, fileName: "recreated.md", localContent: "" },
    { fileId: "raced", choice: "local", localContent: "edit" },
    { fileId: "stale", choice: "local", localContent: "edit", remoteChecksum: "changed" },
  ]);
  assert.deepEqual(results.map(r => r.ok), [false, true, true, true, false, false]);
  assert.deepEqual([...uploads.keys()], ["binary"]);
  assert.deepEqual(Array.from(uploads.get("binary") as Uint8Array), [255, 0]);
  assert.equal(results[1].backup?.encoding, "base64");
  assert.equal(results[1].backup?.content, "AP8=");
  assert.equal(results[2].file, undefined);
  assert.equal(results[3].file?.fileId, "recreated");
  assert.ok(remoteMeta?.files.recreated);
  assert.equal(stats.writes, 1);
});

test("failed verification and history still return overwritten Drive content without advancing baselines", async t => {
  const { stats } = mockDrive(t, ["history-fails"]);
  stats.overwrite = true;
  t.mock.method(console, "error", () => {});
  const { results, remoteMeta, historyJobId } = await resolveDriveConflicts("token", "root", [
    { fileId: "history-fails", choice: "local", localContent: "edited" },
  ]);
  assert.deepEqual(await conflictHistoryResult("root", historyJobId!), []);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].backup?.content, "history-fails");
  assert.equal(remoteMeta, null);
});

test("validate choices before any writes, including duplicate ids and oversized batches", () => {
  const choice = { fileId: "doc", choice: "remote" };
  assert.ok(validResolutions([choice]));
  assert.ok(!validResolutions([choice, choice]));
  assert.ok(!validResolutions([{ ...choice, choice: "local" }]));
  assert.ok(!validResolutions(Array.from({ length: MAX_RESOLUTIONS + 1 }, (_, i) => ({ ...choice, fileId: String(i) }))));
});

test("identical contents skip uploads, backups and history", async t => {
  const { uploads, stats } = mockDrive(t, ["same"]);
  const items = [{ fileId: "same", choice: "local" as const, localContent: "same" }];
  const response = await resolveDriveConflicts("token", "root", items);
  assert.ok(response.results[0].ok);
  assert.equal(response.results[0].backup, undefined);
  assert.equal(uploads.size, 0);
  assert.equal(stats.writes, 0);
});

test("history fallback applies only to failed text and binary files", async t => {
  const { history } = mockDrive(t, ["old", "remote", "binary", "history-fails"]);
  const response = await resolveDriveConflicts("token", "root", [
    { fileId: "old", choice: "local", localContent: "edited" },
    { fileId: "remote", choice: "remote" },
    { fileId: "binary", choice: "local", encoding: "base64", localContent: "/wA=" },
    { fileId: "history-fails", choice: "local", localContent: "edited" },
  ]);
  assert.deepEqual(await conflictHistoryResult("root", response.historyJobId!), ["old"]);
  assert.deepEqual([...history.keys()], ["old"]);
  assert.equal(reverseApplyDiff("edited", history.get("old")!), "old");
  assert.ok(response.results.every(r => r.ok));
  assert.deepEqual(response.results.map(r => r.backup?.content), ["old", undefined, "AP8=", "history-fails"]);
});

test("single-file results carry a backup even when history finishes quickly", async t => {
  mockDrive(t, ["old"]);
  const response = await resolveDriveConflicts("token", "root", [
    { fileId: "old", choice: "local", localContent: "edited" },
  ]);
  assert.deepEqual(await conflictHistoryResult("root", response.historyJobId!), ["old"]);
  assert.equal(response.results[0].backup?.content, "old");
});

test("registry completion releases resolution while Drive history is still blocked", { timeout: 3000 }, async t => {
  const { delayed, history, stats } = mockDrive(t, ["slow"]);
  t.after(() => delayed.resolve());
  const response = await resolveDriveConflicts("token", "root", [
    { fileId: "slow", choice: "local", localContent: "new" },
  ]);
  assert.equal(response.results[0].backup?.content, "slow");
  assert.equal(stats.writes, 1);
  assert.equal(history.size, 0);
  const job = response.historyJobId!;
  assert.ok(job);
  assert.equal(conflictHistoryResult("another-root", job), undefined);
  assert.equal(conflictHistoryResult("root", "unknown"), undefined);
  delayed.resolve();
  assert.deepEqual(await conflictHistoryResult("root", job), ["slow"]);
  assert.equal(reverseApplyDiff("new", history.get("slow")!), "slow");
});
