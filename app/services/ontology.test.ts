import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evaluateOntologyTest, extractOntologyFacts, validateOntology } from "onto-ts";
import { setActiveProjectSelection } from "./active-project";
import { getCachedFile, setCachedFile, setCachedRemoteMeta, getEditHistoryForFile } from "./indexeddb-cache";
import { buildOkfSystemPrompt, discoverOkfBundles, okfOntologyPath } from "./okf-loader";
import { executeOntologyTool } from "./ontology-engine";
import {
  createOntologyContext, discoverOntologies, readOntologyFile, saveOntologyNote, standaloneOntologyPrompt, validOntologyPath,
} from "./ontology-files";
import { ONTOLOGY_TOOLS } from "./ontology-tools";

const workspace = { rootFolderId: "ontology-test", mount: null };
const ontology = JSON.stringify({
  format: "onto-schema/1", prefix: "https://example.org/rules#",
  properties: { price: { type: "integer", functional: true } },
  concepts: { Cheap: { equivalentTo: [{ op: "dataSome", property: "price", range: { lt: 100 } }] } },
});
const facts = JSON.stringify({ individuals: { item: { values: { price: 90 } } } });
const sample = (lang: string) => readFileSync(new URL("../../docs/examples/member-discount" + lang + ".md", import.meta.url), "utf8");
const ctx = createOntologyContext([], "", [], "en");

async function seed(paths: Record<string, string>) {
  const entries = Object.entries(paths).map(([name, content], i) => ({ name, content, id: "file" + i }));
  await setCachedRemoteMeta({
    id: "current", rootFolderId: workspace.rootFolderId, lastUpdatedAt: "", cachedAt: 1,
    files: Object.fromEntries(entries.map(({ name, id }) => [id, { name, md5Checksum: "", modifiedTime: "", mimeType: "text/markdown" }])),
  });
  for (const { name, content, id } of entries) {
    await setCachedFile({ fileName: name, fileId: id, content, md5Checksum: "", modifiedTime: "", cachedAt: 1 });
  }
}

test("draft validation returns reusable JSON-LD with boundary tests and preserves mismatches", async () => {
  assert.deepEqual(ONTOLOGY_TOOLS.map(tool => tool.name), ["describe_ontology", "classify_with_ontology", "validate_ontology"]);
  const result = await executeOntologyTool("validate_ontology", {
    ontology, facts: JSON.stringify({ ...JSON.parse(facts), expected: { item: { Cheap: "refuted" } } }),
  }, ctx);
  assert.equal(result.valid, true);
  assert.match(String(result.document), /type: Ontology/);
  assert.match(String(result.document), /xsd:maxExclusive/);
  assert.doesNotMatch(String(result.document), /onto-schema/);
  assert.match(String(result.document), /"expected"/);
  assert.partialDeepStrictEqual(result.test, { checks: [{ expected: "refuted", actual: "entailed" }] });
  const invalid = await executeOntologyTool("validate_ontology", { ontology: "bad" }, ctx);
  assert.equal(invalid.valid, false);
  const broken = await executeOntologyTool("validate_ontology", { ontology, facts: "{" }, ctx);
  assert.partialDeepStrictEqual(broken.test, { status: "invalid_facts", retry: { properties: { price: "integer" } } });
  assert.equal(extractOntologyFacts(String(broken.document)), null);
});

test("both samples pass all five checks, preserve unknown, and expose the order threshold", () => {
  for (const lang of ["", "-ja"]) {
    const note = sample(lang);
    const checked = validateOntology(note);
    assert.ok(checked.ok);
    const input = extractOntologyFacts(note)!;
    const result = evaluateOntologyTest(checked.schema, input);
    assert.equal(result.status, "ok");
    assert.equal(result.checks?.length, 5);
    assert.ok(result.checks?.every(c => c.actual === c.expected));
    assert.deepEqual(new Set(result.checks?.map(c => c.actual)), new Set(["entailed", "refuted", "unknown"]));
    const changed = evaluateOntologyTest(checked.schema, input.replace("2999", "3000"));
    assert.deepEqual(changed.checks?.filter(c => c.actual !== c.expected).map(c => c.individual), ["orderB"]);
  }
});

test("standalone selection is explicit, local and independent of OKF, with safe saves", async () => {
  await seed({ "unused.md": "# Unrelated", "Secrets/rules.md": sample(""), "Notes/loyalty.md": sample("-ja") });
  const { all, suggested } = await discoverOntologies();
  assert.deepEqual(all.map(f => f.path), ["Notes/loyalty.md", "unused.md"]);
  assert.deepEqual(suggested.map(f => f.path), ["Notes/loyalty.md"]);
  for (const path of ["../rules.md", "a//b.md", "/rules.md", "Jobs/.private.md", "Secrets/rules.md", "x.json"]) {
    assert.equal(validOntologyPath(path), false, path);
  }
  const draft = await executeOntologyTool("validate_ontology", { ontology, facts }, ctx);
  const doc = String(draft.document);
  const created = await saveOntologyNote(workspace, "Rules.md", doc);
  await assert.rejects(saveOntologyNote(workspace, "Rules.md", "duplicate"));
  assert.equal((await readOntologyFile(created))?.content, doc);
  const selected = [created, ...suggested];
  const active = createOntologyContext(selected, "", [], "en");
  const prompt = standaloneOntologyPrompt(selected);
  assert.match(prompt, /Notes\/loyalty.md/);
  assert.match(prompt, /Rules.md/);
  assert.doesNotMatch(prompt, /DiscountOrder/);
  const args = { ontologyId: "Rules.md", facts, concepts: ["Cheap"] };
  assert.partialDeepStrictEqual(await executeOntologyTool("classify_with_ontology", args, active), {
    status: "ok", individuals: [{ individual: "item", concepts: [{ status: "entailed" }] }],
  });
  assert.ok((await executeOntologyTool("describe_ontology", args, ctx)).error);
  assert.ok((await executeOntologyTool("describe_ontology", { ontologyId: "unused.md" }, active)).error);
  assert.ok((await executeOntologyTool("describe_ontology", { ...args, bundleId: "" }, active)).error);
  const japanese = createOntologyContext(selected, "", [], "ja");
  const missing = await executeOntologyTool("classify_with_ontology", {
    ontologyId: "Notes/loyalty.md",
    facts: JSON.stringify({ individuals: { ren: { values: { active: true } } } }),
    individuals: ["ren"], concepts: ["PreferredMember"],
  }, japanese);
  assert.partialDeepStrictEqual(missing, {
    status: "ok",
    individuals: [{ individual: "ren", concepts: [{
      status: "unknown", label: "優待会員", citations: [{ id: "policy" }], missing: [{ property: "purchases" }],
    }] }],
  });
  const invalid = await executeOntologyTool("classify_with_ontology", { ...args, facts: '{"individuals":{"x":{"values":{"other":9}}}}' }, active);
  assert.equal(invalid.status, "invalid_facts");
  await saveOntologyNote(workspace, created.path, doc + "\n", { ...created, content: doc });
  await assert.rejects(saveOntologyNote(workspace, created.path, "stale", { ...created, content: doc }));
  assert.equal((await getCachedFile(created.fileId))?.content, doc + "\n");
  assert.ok((await getEditHistoryForFile(created.fileId))?.diffs.length);
});

test("OKF limits access to active bundles and reads complete definitions exceeding the excerpt limit", async () => {
  await seed({
    "Knowledge/shop/index.md": "# Orders", "Knowledge/shop/ontology.md": " ".repeat(23000) + "\n" + sample(""),
    "Knowledge/other/index.md": "# Other", "Knowledge/other/ontology.md": sample("-ja"),
    "Knowledge/Shop/ontology.md": "Invalid ontology in another folder",
    "Root/index.md": "# Index", "Root/ontology.md": sample(""),
  });
  assert.ok((await discoverOkfBundles("Knowledge")).every(bundle => bundle.hasOntology));
  const prompt = await buildOkfSystemPrompt("Knowledge", ["shop"], true);
  assert.match(prompt, /classify_with_ontology/);
  assert.doesNotMatch(prompt, /DiscountOrder|Other/);
  assert.doesNotMatch(await buildOkfSystemPrompt("Knowledge", ["shop"]), /classify_with_ontology/);
  const active = createOntologyContext([], "Knowledge", ["shop"], "en");
  const result = await executeOntologyTool("describe_ontology", { bundleId: "shop" }, active);
  assert.equal(result.ontology, "Knowledge/shop/ontology.md");
  assert.ok((await executeOntologyTool("describe_ontology", { bundleId: "other" }, active)).error);
  assert.equal(okfOntologyPath("Knowledge", "../other"), null);
  const root = createOntologyContext([], "Root", [""], "en");
  assert.equal((await executeOntologyTool("validate_ontology", { ontology, bundleId: "" }, root)).suggestedPath, "Root/ontology.md");
  assert.equal((await executeOntologyTool("describe_ontology", { bundleId: "" }, root)).ontology, "Root/ontology.md");
});

test("project notes keep path identity, survive local reads and cannot cross projects", async () => {
  setActiveProjectSelection({ orgId: "org", projectId: "a" });
  try {
    const project = { ...workspace, mount: "gcs:org/a" };
    const file = await saveOntologyNote(project, "Project.md", sample(""));
    assert.equal(file.fileId, "Project.md");
    assert.equal((await getCachedFile(file.fileId))?.dirty, true);
    assert.ok(await readOntologyFile(file));
    await assert.rejects(saveOntologyNote(project, file.path, sample("-ja")));
    const active = createOntologyContext([file], "", [], "en");
    setActiveProjectSelection({ orgId: "org", projectId: "b" });
    await saveOntologyNote({ ...project, mount: "gcs:org/b" }, file.path, sample("-ja"));
    assert.ok((await executeOntologyTool("describe_ontology", { ontologyId: file.path }, active)).error);
    await assert.rejects(saveOntologyNote(project, "Another.md", sample("")));
  } finally {
    setActiveProjectSelection(null);
  }
});
