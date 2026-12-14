import { Graph, layout, type Point } from "@dagrejs/dagre";
import { Parser, type Term } from "n3";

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

export function buildTurtleDiagram(source: string) {
  if (source.length > MAX_SOURCE_LENGTH) return { kind: "large" } as const;
  const namespaces: Namespace[] = [];
  const triples = new Parser({ format: "Turtle", blankNodePrefix: "_:" }).parse(source, null,
    (prefix, iri) => namespaces.push({ prefix: prefix + ":", iri: iri.value }));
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
