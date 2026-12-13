import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { md5HashString } from "kiokuflow-sync-core/hash";
import { buildEntryBlock, serializeMemoFile } from "../dashboard/memo/memoTimeline";
import { setCachedFile, setCachedRemoteMeta, getCachedFile, getEditHistoryForFile } from "./indexeddb-cache-drive";
import { flushTimelinePushes, mutateTimelineFile } from "./timeline-drive";
import { prepareDriveMerge } from "./drive-merge";
import type { ConflictInfo } from "../hooks/useSync";
import { mergeTimelineDay } from "./timeline-day-merge";

const name = "Dashboards/Timeline/Timeline/2026-12-12.md";
const post = (id: string, body = id) => buildEntryBlock({ id, body, createdAt: "2026-12-12T00:00:00.000Z" });
const day = (...blocks: string[]) => serializeMemoFile("timeline:Timeline", blocks);

test("merges disjoint edits and removals, deferring divergent edits and ambiguous IDs", () => {
  const base = day(post("a"), post("b"));
  assert.equal(mergeTimelineDay(base, day(post("b")), day(post("a"), post("b", "edited"))), day(post("b", "edited")));
  assert.equal(mergeTimelineDay(base, day(post("b")), day(post("a", "edited"), post("b"))), null);
  assert.equal(mergeTimelineDay("", day(post("a"), post("a")), day(post("b"))), null);
});

test("realtime push retries a competing append and acknowledges the merged day", async t => {
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  t.mock.getter(globalThis, "navigator", () => ({ onLine: true }) as Navigator);
  const base = day(post("a"));
  const file = { name, modifiedTime: new Date().toISOString(), mimeType: "text/markdown", md5Checksum: md5HashString(base) };
  await setCachedRemoteMeta({ id: "current", rootFolderId: "root", files: { daily: file }, lastUpdatedAt: "", cachedAt: 1 });
  await setCachedFile({ ...file, fileId: "daily", fileName: name, content: base, cachedAt: 1 });
  let remote = day(post("a"), post("other"));
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const checksum = md5HashString(remote);
    if (!init?.body) return Response.json({ content: remote, md5Checksum: checksum });
    const body = JSON.parse(String(init.body));
    if (body.action === "findByName") return Response.json({ file: { ...file, id: "daily", md5Checksum: checksum } });
    assert.equal(body.action, "upsertChecked");
    assert.equal(body.expectedMd5Checksum, checksum);
    if (++writes === 1) {
      remote = day(post("a"), post("other"), post("racing"));
      return new Response(null, { status: 409 });
    }
    remote = body.content;
    return Response.json({ file: { ...file, id: "daily", md5Checksum: md5HashString(remote) } });
  });
  await mutateTimelineFile(name, () => day(post("a", "local edit")));
  await flushTimelinePushes();
  assert.equal(writes, 2);
  assert.equal(remote, day(post("a", "local edit"), post("other"), post("racing")));
  assert.equal((await getCachedFile("daily"))?.content, remote);
  assert.equal(await getEditHistoryForFile("daily"), undefined);
});

test("realtime conflict requests a proposal only for the overlapping post without writing it", async t => {
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  t.mock.getter(globalThis, "navigator", () => ({ onLine: true }) as Navigator);
  const base = day(post("one", "meeting"), post("two", "private"));
  const local = day(post("one", "early meeting"), post("two", "private"));
  const remote = day(post("one", "meeting today"), post("two", "private"));
  const file = { name, modifiedTime: new Date().toISOString(), mimeType: "text/markdown", md5Checksum: md5HashString(base) };
  await setCachedRemoteMeta({ id: "current", rootFolderId: "root", files: { daily: file }, lastUpdatedAt: "", cachedAt: 1 });
  await setCachedFile({ ...file, fileId: "daily", fileName: name, content: base, cachedAt: 1 });
  let conflict: ConflictInfo | undefined;
  events.addEventListener("timeline-merge-needed", e => { conflict = (e as CustomEvent).detail; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    const md5Checksum = md5HashString(remote);
    if (!init?.body) return Response.json({ content: remote, md5Checksum });
    const body = JSON.parse(String(init.body));
    if (body.action === "findByName") return Response.json({ file: { ...file, id: "daily", md5Checksum } });
    if (body.action === "pullDirect") return Response.json({ files: [{ fileId: "daily", content: remote }] });
    assert.equal(url, "/api/sync/merge");
    assert.deepEqual(body, { base: "meeting", local: "early meeting", remote: "meeting today" });
    calls++;
    return Response.json({ merged: "early meeting today" });
  });
  await mutateTimelineFile(name, () => local);
  await flushTimelinePushes();
  assert.ok(conflict);
  assert.equal(calls, 0);
  const { merge, automatic } = await prepareDriveMerge(conflict, new AbortController().signal);
  assert.equal(calls, 1);
  assert.equal(automatic, true);
  assert.equal(merge.content, day(post("one", "early meeting today"), post("two", "private")));
  assert.equal((await getCachedFile("daily"))?.content, local);
});
