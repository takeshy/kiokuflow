import { Graph, layout, type Point } from "@dagrejs/dagre";
import { Lexer, Parser, type Term } from "n3";

interface Node {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  title: string;
  literal: boolean;
}

interface Edge {
  x: number;
  y: number;
  width: number;
  height: number;
  points: Point[];
  label: string;
  title: string;
}

export type Namespace = { prefix: string; iri: string };

// Bound synchronous parsing and layout in previews that can include many embeds.
const MAX_SOURCE_LENGTH = 100_000;
const MAX_TRIPLES = 200;

function labelSize(text: string) {
  const chars = Array.from(text.replace(/\s+/g, " "));
  const label = chars.length > 32 ? chars.slice(0, 31).join("") + "…" : chars.join("");
  const width = Array.from(label).reduce((n, char) => n + (char.charCodeAt(0) > 255 ? 14 : 8), 24);
  return { label, width };
}

function parseTurtle(source: string) {
  const namespaces: Namespace[] = [];
  const triples = new Parser({ format: "Turtle", blankNodePrefix: "_:" }).parse(source, null,
    (prefix, iri) => namespaces.push({ prefix: prefix + ":", iri: iri.value }));
  return { namespaces, triples };
}

// Some examples use ex:label/Name for ex:label\/Name. Skip comments, IRIs
// and all four literal forms so the preview never rewrites their contents.
function escapeLocalPaths(source: string) {
  const protectedText = /(#[^\r\n]*|<[^<>\r\n]*>|"""(?:\\[\s\S]|(?!""")[^\\])*"""|'''(?:\\[\s\S]|(?!''')[^\\])*'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')/g;
  const path = /(?<![\p{L}\p{N}_.-])[\p{L}\p{N}_.-]*:[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)+/gu;
  return source.split(protectedText).map((part, index) => index % 2 ? part
    : part.replace(path, name => name.replaceAll("/", "\\/"))).join("");
}

function parseSnippet(source: string, prefixes?: ReadonlyMap<string, string>) {
  try {
    return parseTurtle(source);
  } catch (error) {
    const snippet = escapeLocalPaths(source);
    const missing = new Map<string, string>();
    const local = new Set<string>();
    for (const token of new Lexer({ n3: false }).tokenize(snippet)) {
      if (token.type === "prefix" && token.value !== undefined) local.add(token.value);
      if (token.type !== "prefixed" && token.type !== "type") continue;
      const prefix = token.prefix;
      if (prefix === undefined || local.has(prefix)) continue;
      const iri = prefixes?.get(prefix) ?? (prefix === "skosxl" ? "http://www.w3.org/2008/05/skos-xl#" : undefined);
      if (iri) missing.set(prefix, iri);
    }
    if (!missing.size && snippet === source) throw error;
    // Keep the original line numbers and the source toggle unchanged.
    const header = Array.from(missing, ([prefix, iri]) => `@prefix ${prefix}: <${iri}> . `).join("");
    return parseTurtle(header + snippet);
  }
}

export function buildTurtleDiagram(source: string, prefixesInScope?: ReadonlyMap<string, string>) {
  if (source.length > MAX_SOURCE_LENGTH) return { kind: "large" } as const;
  const { namespaces, triples } = parseSnippet(source, prefixesInScope);
  if (triples.length > MAX_TRIPLES) return { kind: "large" } as const;
  if (!triples.length) return { kind: "namespaces", namespaces } as const;

  // Resolve labels only after parsing, using the longest matching namespace.
  const prefixes = [...new Map(namespaces.map(ns => [ns.prefix, ns])).values()].sort((a, b) => b.iri.length - a.iri.length);
  const compact = (iri: string) => {
    const match = prefixes.find(ns => iri.startsWith(ns.iri));
    return match ? match.prefix + iri.slice(match.iri.length) : iri;
  };
  const graph = new Graph<{ width?: number; height?: number; rankdir: string; marginx: number; marginy: number }, Node, Edge>({ multigraph: true });
  graph.setGraph({ rankdir: "LR", marginx: 20, marginy: 20 });
  const ids = new Map<string, string>();
  function addNode(term: Term) {
    const existing = ids.get(term.id);
    if (existing) return existing;
    const id = "n" + ids.size;
    ids.set(term.id, id);
    const label = term.termType === "NamedNode" ? compact(term.value) : term.id;
    graph.setNode(id, {
      ...labelSize(label), height: 38, x: 0, y: 0, title: term.id, literal: term.termType === "Literal",
    });
    return id;
  }

  for (const { subject, predicate, object } of triples) {
    const label = predicate.value === "http://www.w3.org/1999/02/22-rdf-syntax-ns#type" ? "a" : compact(predicate.value);
    graph.setEdge(addNode(subject), addNode(object), {
      ...labelSize(label), height: 20, points: [], x: 0, y: 0, title: predicate.value,
    }, predicate.value);
  }
  layout(graph);
  return {
    kind: "graph", namespaces,
    width: graph.graph().width!, height: graph.graph().height!,
    nodes: graph.nodes().map(id => graph.node(id)),
    edges: graph.edges().map(edge => graph.edge(edge)),
  } as const;
}
