import assert from "node:assert/strict";
import test from "node:test";
import { writeVerifiedSyncMeta } from "./sync-meta.server";

test("sync detects an overwritten registry even when file contents did not change", async t => {
  const file = { name: "note.md", md5Checksum: "hash", modifiedTime: "now", mimeType: "text/plain" };
  const meta = { lastUpdatedAt: "now", files: { note: { ...file, shared: true, publicPath: "/public/note" } } };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let overwrite = false;
  let written = "";
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.searchParams.has("q")) {
      return Response.json({ files: [{ id: "registry", name: "_sync-meta.json", mimeType: "application/json" }] });
    }
    if (init?.method === "PATCH") {
      written = String(init.body);
      return Response.json({ id: "registry" });
    }
    assert.equal(url.searchParams.get("alt"), "media");
    return overwrite ? Response.json({ ...meta, files: { note: file } }) : new Response(written);
  };
  await writeVerifiedSyncMeta("token", "root", meta);
  assert.deepEqual(JSON.parse(written), meta);
  overwrite = true;
  await assert.rejects(writeVerifiedSyncMeta("token", "root", meta), /metadata changed/);
});
