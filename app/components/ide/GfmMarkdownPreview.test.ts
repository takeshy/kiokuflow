import assert from "node:assert/strict";
import test from "node:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTurtleDiagram } from "~/services/turtle-diagram";
import GfmMarkdownPreview from "./GfmMarkdownPreview";
import TurtlePreview from "./TurtlePreview";

test("footnote links and repeated backlinks keep citation numbers and stay inside their own preview", () => {
  const content = [
    "Hoganらの定義[^20] とオントロジー[^21]。再掲[^21]",
    "## 原注・参考文献",
    "[^20]: Noy et al.\n[^21]: Ehrlinger & Wöß",
  ].join("\n\n");
  const note = () => createElement(GfmMarkdownPreview, { content, openLinksInNewTab: true, fileList: [] });
  const html = renderToStaticMarkup(createElement(Fragment, null, note(), note()));
  const hrefs = Array.from(html.matchAll(/href="#([^"]+)"/g), match => match[1]);
  const ids = Array.from(html.matchAll(/ id="([^"]*?-fn(?:ref)?-[^"]+)"/g), match => match[1]);
  assert.equal(hrefs.length, 12);
  assert.equal(new Set(ids).size, 10);
  for (const target of hrefs) assert.ok(ids.includes(target));
  assert.match(html, /-fn-21">21<\/a>/);
  assert.match(html, /-fn-20"[^>]*value="20"/);
  assert.match(html, /-fnref-21-2"/);
  assert.doesNotMatch(html, /target="_blank"/);
});

test("prefix declarations alone produce namespace mappings without invented triples", () => {
  const source = [
    "@prefix owl:    <http://www.w3.org/2002/07/owl#> .",
    "@prefix ntwf:   <https://ontology.specialsolutions.example.com/workflow#> .",
  ].join("\n");
  const result = buildTurtleDiagram(source);
  assert.equal(result.kind, "namespaces");
  assert.deepEqual(result.namespaces, [
    { prefix: "owl:", iri: "http://www.w3.org/2002/07/owl#" },
    { prefix: "ntwf:", iri: "https://ontology.specialsolutions.example.com/workflow#" },
  ]);
  const html = renderToStaticMarkup(createElement(TurtlePreview, { source }));
  assert.match(html, /<dt[^>]*>ntwf:<\/dt>/);
  assert.doesNotMatch(html, /<polyline/);
});

test("RDF graphs preserve parallel predicates, cycles, types, literals and blank nodes", () => {
  const source = `@prefix ex: <https://example.org/> .
ex:job a ex:Task ; ex:next ex:b ; ex:also ex:b ; ex:title "確認"@ja .
ex:b ex:next ex:job ; ex:info [ ex:label "確認"@en ] .`;
  const graph = buildTurtleDiagram(source);
  assert.equal(graph.kind, "graph");
  assert.equal(graph.nodes.length, 6);
  assert.equal(graph.edges.length, 7);
  assert.ok(graph.nodes.some(node => node.label === "ex:Task"));
  assert.ok(graph.edges.some(edge => edge.label === "a"));
  assert.ok(graph.edges.every(edge => edge.points.length >= 2 && Number.isFinite(edge.x)));
  assert.equal(graph.nodes.filter(node => node.literal).length, 2);
  const html = renderToStaticMarkup(createElement(TurtlePreview, { source }));
  assert.equal(html.match(/<polyline/g)?.length, 7);
});

test("invalid Turtle leaves the escaped source visible, and other languages still render as code", () => {
  const html = renderToStaticMarkup(createElement(TurtlePreview, { source: "<script>alert(1)</script>" }));
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  const js = renderToStaticMarkup(createElement(GfmMarkdownPreview, { content: "```js\nconst x = 1;\n```" }));
  assert.match(js, /hljs-keyword/);
});
