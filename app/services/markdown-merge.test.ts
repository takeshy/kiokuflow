import test from "node:test";
import assert from "node:assert/strict";
import { proposeMarkdownMerge } from "./markdown-merge";
import { buildEntryBlock, serializeMemoFile } from "../dashboard/memo/memoTimeline";

const original = { base: "明日は会議。", local: "明日は10時に会議。", remote: "明日は会議。資料を準備。" };
const merged = "明日は10時に会議。資料を準備。";
const noAI = async () => assert.fail("unexpected AI call");

test("merge independent line edits without AI and keep frontmatter", async () => {
  const result = await proposeMarkdownMerge({
    base: "---\nid: 1\n---\na\nb\n", local: "---\nid: 2\n---\nA\nb\n", remote: "---\nid: 1\n---\na\nB\n",
  }, noAI);
  assert.equal(result.content, "---\nid: 2\n---\nA\nB\n");
});

test("send only overlapping lines and check additive edits", async () => {
  const wrap = (s: string) => "---\nprivate: yes\n---\nsecret\n" + s + "\n";
  const result = await proposeMarkdownMerge({
    base: wrap(original.base), local: wrap(original.local), remote: wrap(original.remote),
  }, async part => {
    assert.deepEqual(part, { base: original.base + "\n", local: original.local + "\n", remote: original.remote + "\n" });
    return merged;
  });
  assert.deepEqual(result, { content: wrap(merged), automatic: true });
  assert.equal((await proposeMarkdownMerge(original, async () => "unverified")).automatic, false);
});

test("timeline keeps unrelated posts and metadata out of the prompt", async () => {
  const post = (id: string, body: string) => buildEntryBlock({ id, body, createdAt: "2026-12-12T00:00:00.000Z" });
  const day = (s: string, other: string) => serializeMemoFile("timeline:Timeline", [post("a", s), post("b", other)]);
  const result = await proposeMarkdownMerge({
    base: day(original.base, "private"), local: day(original.local, "changed"), remote: day(original.remote, "private"),
  }, async part => { assert.deepEqual(part, original); return merged; });
  assert.equal(result.content, day(merged, "changed"));
});

test("deletion, conflicting headers and unsafe answers require manual review", async () => {
  await assert.rejects(proposeMarkdownMerge({ ...original, local: "" }, noAI), /Manual/);
  await assert.rejects(proposeMarkdownMerge({ ...original, local: "---\nx: 1\n---\na", remote: "---\nx: 2\n---\nb" }, noAI), /Manual/);
  for (const text of ["", original.local, "---\nextra", "<<<<<<< HEAD"]) {
    await assert.rejects(proposeMarkdownMerge(original, async () => text), /Manual/);
  }
});
