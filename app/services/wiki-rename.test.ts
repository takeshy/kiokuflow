import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { getCachedFile, getEditHistoryForFile, setCachedFile, type CachedTreeNode } from "./indexeddb-cache";
import { setActiveProjectSelection } from "./active-project";
import { getOriginalContentForPush } from "./edit-history-local";
import { registerMarkdownDraft } from "./open-markdown-drafts";
import { trackWikiRenames } from "./wiki-rename";
import { replaceCachedNote } from "./indexeddb-cache-drive";

function note(id: string, name = id): CachedTreeNode {
  return { id, name, mimeType: "text/markdown", isFolder: false };
}

async function seed(fileId: string, fileName = fileId) {
  await setCachedFile({ fileId, fileName, content: "[[old]]", rawContentBase64: "stale", md5Checksum: "base",
    modifiedTime: "", cachedAt: 1, dirty: false, revision: "7" });
}

test("rename rewrites cached workspace notes, saves a reversible diff, and protects drafts and unrelated files", async () => {
  const nodes = [note("target", "old.md"), note("a.md"), note("busy.md")];
  for (const id of ["a.md", "busy.md", "external.md"]) await seed(id);
  const close = registerMarkdownDraft("busy.md", () => false);
  try {
    const links = trackWikiRenames(nodes);
    links.add("target", "new.md");
    await links.apply();
    const saved = await getCachedFile("a.md");
    assert.equal(saved?.content, "[[new]]");
    assert.equal(saved?.rawContentBase64, undefined);
    assert.equal(saved?.md5Checksum, "base");
    assert.equal(await getOriginalContentForPush("a.md"), "[[old]]");
    for (const id of ["busy.md", "external.md"]) {
      assert.equal((await getCachedFile(id))?.content, "[[old]]");
      assert.equal(await getEditHistoryForFile(id), undefined);
    }
    assert.equal(await replaceCachedNote("a.md", "a.md", "[[old]]", "stale update", () => true), false);
    assert.equal((await getCachedFile("a.md"))?.content, "[[new]]");
  } finally {
    close();
  }
});

test("a pending note is updated using its new ID after migration", async () => {
  const links = trackWikiRenames([note("new:old.md", "old.md")]);
  await seed("new:fresh.md", "fresh.md");
  links.add("new:old.md", "fresh.md");
  await links.apply();
  assert.equal((await getCachedFile("new:fresh.md"))?.content, "[[fresh]]");
  assert.equal((await getEditHistoryForFile("new:fresh.md"))?.filePath, "fresh.md");
});

test("project notes keep sync revision and dirty state, and switching projects stops a rewrite", async () => {
  const nodes = [note("old.md"), note("source.md")];
  setActiveProjectSelection({ orgId: "org", projectId: "one" });
  try {
    await seed("source.md");
    const links = trackWikiRenames(nodes);
    links.add("old.md", "fresh.md");
    await links.apply();
    const saved = await getCachedFile("source.md");
    assert.equal(saved?.content, "[[fresh]]");
    assert.equal(saved?.dirty, true);
    assert.equal(saved?.revision, "7");
    assert.equal(await getOriginalContentForPush("source.md"), "[[old]]");
    setActiveProjectSelection({ orgId: "org", projectId: "two" });
    await seed("source.md");
    await links.apply();
    assert.equal((await getCachedFile("source.md"))?.content, "[[old]]");
  } finally {
    setActiveProjectSelection(null);
  }
});
