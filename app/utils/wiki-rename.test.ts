import assert from "node:assert/strict";
import test from "node:test";
import { resolveWikiTarget, wikiEmbedsFromDrop, wikiTargetForFile } from "./wiki-links";
import { wikiLinkRewriter } from "./wiki-rename";
import { parseEmbedSpec } from "./wiki-subpath";

const files = ["A/メモ.md", "B/メモ.md", "plan.md", "A/image.png", "file.pdf"].map(path =>
  ({ id: path, path, name: path.split("/").pop()! }));

test("wiki links distinguish ambiguous names from missing notes, including root collisions", () => {
  assert.equal(resolveWikiTarget(files, "メモ"), null);
  assert.equal(resolveWikiTarget(files, "unknown"), undefined);
  assert.equal(resolveWikiTarget(files, "a/メモ.MD#見出し"), files[0]);
  assert.equal(wikiTargetForFile(files, files[1]), "B/メモ");
  const root = { id: "root", path: "メモ.md", name: "メモ.md" };
  const all = [...files, root];
  assert.equal(wikiTargetForFile(all, root), "./メモ");
  assert.equal(resolveWikiTarget(all, "./メモ"), root);
});

test("only unambiguous successful renames change, preserving headings, aliases, embeds and extensions", () => {
  const rewrite = wikiLinkRewriter(files, new Map([["A/メモ.md", "C/資料.md"], ["A/image.png", "C/image.png"]]));
  assert.equal(rewrite("![[A/メモ#題|説明]] [[A/メモ.md]] [[メモ]] [[B/メモ]] ![[A/image.png|90]]"),
    "![[C/資料#題|説明]] [[C/資料.md]] [[メモ]] [[B/メモ]] ![[C/image.png|90]]");
});

test("a new collision qualifies links to both the renamed note and its namesake", () => {
  const before = [...files, { id: "other", name: "list.md", path: "B/list.md" }];
  const rewrite = wikiLinkRewriter(before, new Map([["plan.md", "list.md"]]));
  assert.equal(rewrite("[[plan]] [[list#Name]]"), "[[./list]] [[B/list#Name]]");
});

test("batch changes do not cascade or touch examples, escaped syntax or open fences", () => {
  const rewrite = wikiLinkRewriter(files, new Map([["plan.md", "file.pdf"], ["file.pdf", "next.pdf"]]));
  const code = ["`[[plan]]`", "`` [[plan]] ``", "\\[[plan]]", "", "    [[plan]]", "", "> ~~~md", "> [[plan]]", "> ~~~", "```js", "[[plan]]"].join("\r\n");
  assert.equal(rewrite("[[plan]] [[file.pdf]]\r\n" + code), "[[file.pdf]] [[next.pdf]]\r\n" + code);
});

test("raw editor tree drops preserve order, qualify duplicate names, and ignore unknown IDs", () => {
  const drop = (one: string, many = "") => wikiEmbedsFromDrop(files, { getData: key => key.endsWith("ids") ? many : one });
  assert.equal(drop("plan.md"), "![[plan]]");
  assert.equal(drop("", JSON.stringify(["unknown", "A/メモ.md", "file.pdf"])), "![[A/メモ]]\n![[file.pdf]]");
  assert.equal(drop("", "{"), "");
});

test("PDF pages and sizes accept positive numbers and preserve Markdown subpaths", () => {
  assert.equal(parseEmbedSpec("file.pdf#page=12#height=410").page, 12);
  assert.equal(parseEmbedSpec("file.pdf#page=12&height=410").height, 410);
  assert.equal(parseEmbedSpec("file.pdf#page=-3").page, undefined);
  assert.equal(parseEmbedSpec("file.pdf#page=2|600x300").height, 300);
  assert.equal(parseEmbedSpec("plan#^block").subpath, "^block");
});
