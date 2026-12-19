import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { MANUAL_CAPTURES } from "./manual-capture-manifest";

test("manual image references stay represented by the Storybook capture manifest", () => {
  const chapterDir = path.resolve("app/components/manual/chapters");
  const referenced = new Set<string>();

  for (const entry of readdirSync(chapterDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".tsx")) continue;
    const source = readFileSync(path.join(chapterDir, entry.name), "utf8");
    for (const match of source.matchAll(/src="\/images\/([^"]+)"/g)) {
      referenced.add(match[1]);
    }
  }

  const manifested = new Set(MANUAL_CAPTURES.map((capture) => capture.fileName));
  assert.deepEqual([...manifested].sort(), [...referenced].sort());
  for (const fileName of referenced) {
    assert.equal(existsSync(path.resolve("public/images", fileName)), true, `${fileName} must exist in public/images`);
  }
});

for (const fileName of ["README.md", "README_ja.md", "app/routes/lp.tsx"]) {
  test(`${fileName} image references exist`, () => {
    const source = readFileSync(path.resolve(fileName), "utf8");
    // Markdown links are relative to their README. The site serves /images from public.
    const references = source.matchAll(/[( "'`](\/?(?:[\w.-]+\/)*images\/[\w./-]+)/g);
    const paths = new Set(Array.from(references, match => match[1]));
    assert.ok(paths.size > 0, `No image references found in ${fileName}`);
    for (const image of paths) {
      const target = image.startsWith("/")
        ? path.resolve("public", image.slice(1))
        : path.resolve(path.dirname(fileName), image);
      assert.ok(existsSync(target), `${fileName} references missing image ${image}`);
    }
  });
}
