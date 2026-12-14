import assert from "node:assert/strict";
import { text } from "node:stream/consumers";
import test from "node:test";
import { prerenderToNodeStream } from "react-dom/static";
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

test("Turtle fences share earlier declarations only within the same Markdown preview", async () => {
  const fence = (body: string, lang = "turtle") => `~~~${lang}\n${body}\n~~~`;
  const example = fence("ntwf:Step a ntwf:Class .");
  const content = [
    example,
    fence("@prefix ntwf: <https://one.example/#> .\n@prefix unused: <https://unused.example/> .", "ttl"),
    fence("@prefix ntwf: <https://ignored.example/> .", "text"),
    fence('ntwf:Step ntwf:label """\n@prefix ntwf: <https://literal.example/> .\n""" .'),
    example,
    fence("PREFIX ntwf: <https://two.example/#>\nntwf:Step a ntwf:Class .", "TTL"),
    example,
  ].join("\n\n");
  const note = (content: string) => createElement(GfmMarkdownPreview, { content, fileList: [] });
  const { prelude } = await prerenderToNodeStream(createElement(Fragment, null, note(content), note(example)));
  const html = await text(prelude);
  assert.equal(html.match(/Undefined prefix &quot;ntwf:&quot;/g)?.length, 2);
  assert.equal(html.match(/<title>https:\/\/one.example\/#Step<\/title>/g)?.length, 2);
  assert.equal(html.match(/<title>https:\/\/two.example\/#Step<\/title>/g)?.length, 2);
  assert.equal(html.match(/<dt[^>]*>unused:<\/dt>/g)?.length, 1);
});

test("Turtle preview resolves SKOS-XL and paths without changing literals or explicit namespaces", () => {
  const source = `ntwf:Gate skosxl:prefLabel ntwf:label/Gate .
ntwf:label/Gate skosxl:literalForm "ntwf:label/Gate"@en ;
  ntwf:url <https://example.org/ntwf:label/Gate> .`;
  const prefixes = new Map([["ntwf", "https://example.org/#"]]);
  const graph = buildTurtleDiagram(source, prefixes);
  assert.equal(graph.kind, "graph");
  assert.equal(graph.edges.length, 3);
  assert.ok(graph.edges.some(edge => edge.title === "http://www.w3.org/2008/05/skos-xl#prefLabel"));
  assert.ok(graph.nodes.some(node => node.title === "https://example.org/#label/Gate"));
  assert.ok(graph.nodes.some(node => node.title === '"ntwf:label/Gate"@en'));
  assert.ok(graph.nodes.some(node => node.title === "https://example.org/ntwf:label/Gate"));
  const override = buildTurtleDiagram("@prefix skosxl: <https://custom.example/> .\n" + source, prefixes);
  assert.equal(override.kind, "graph");
  assert.ok(override.edges.some(edge => edge.title === "https://custom.example/prefLabel"));
  assert.throws(() => buildTurtleDiagram("ntwf:Gate a ntwf:Class .\nunknown:x a ntwf:Class .", prefixes),
    /Undefined prefix "unknown:" on line 2/);
});
