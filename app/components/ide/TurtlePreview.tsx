import { useId, useMemo, useState } from "react";
import { ArrowRight, Code2, Network, Minus, Plus } from "lucide-react";
import { useI18n } from "~/i18n/context";
import { buildTurtleDiagram, type Namespace } from "~/services/turtle-diagram";

function Namespaces({ items }: { items: Namespace[] }) {
  return <dl className="divide-y divide-gray-100 px-4 dark:divide-gray-800">
    {items.map(({ prefix, iri }, index) => (
      <div key={index} className="flex items-center gap-3 py-2 font-mono text-xs">
        <dt className="w-20 shrink-0 break-all rounded-md bg-indigo-50 px-2 py-1 text-center font-semibold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">{prefix}</dt>
        <dd className="flex min-w-0 items-center gap-3">
          <ArrowRight aria-hidden size={16} className="shrink-0 text-gray-400" />
          <span className="break-all">{iri}</span>
        </dd>
      </div>
    ))}
  </dl>;
}

export default function TurtlePreview({ source, prefixes }: {
  source: string;
  prefixes?: ReadonlyMap<string, string>;
}) {
  const ja = useI18n().language === "ja";
  const marker = useId();
  const [showSource, setShowSource] = useState(false);
  const [zoom, setZoom] = useState(1);
  const diagram = useMemo(() => {
    try { return buildTurtleDiagram(source, prefixes); }
    catch (error) { return { kind: "error", message: error instanceof Error ? error.message : "" } as const; }
  }, [source, prefixes]);
  const code = <pre className="overflow-x-auto bg-gray-900 p-4 text-sm text-gray-100"><code className="language-turtle">{source}</code></pre>;
  if (diagram.kind === "large" || diagram.kind === "error") {
    return <div className="not-prose my-4">
      <p className="mb-1 text-sm text-amber-700 dark:text-amber-300">{diagram.kind === "large"
        ? (ja ? "図が大きすぎるため、Turtle のソースを表示します。" : "This diagram is too large. Showing the Turtle source.")
        : (ja ? "Turtle を図に変換できませんでした。 " : "Could not draw the Turtle graph. ") + diagram.message}</p>
      {code}
    </div>;
  }
  if (diagram.kind === "namespaces" && !diagram.namespaces.length) return code;
  const namespaceTitle = ja ? "名前空間" : "Namespaces";
  const title = diagram.kind === "graph" ? (ja ? "RDF グラフ" : "RDF graph") : namespaceTitle;
  const button = "flex items-center gap-1 rounded px-2 py-1 hover:bg-gray-200 disabled:opacity-40 dark:hover:bg-gray-700";
  return <figure className="not-prose my-4 overflow-hidden rounded-lg border border-gray-200 bg-white text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100">
    <figcaption className="flex flex-wrap items-center gap-1 bg-gray-50 px-3 py-2 text-xs dark:bg-gray-800">
      <Network size={16} className="text-indigo-500" />
      <span className="mr-auto font-semibold">{title}</span>
      {diagram.kind === "graph" && !showSource && <>
        <button type="button" className={button} aria-label={ja ? "縮小" : "Zoom out"} disabled={zoom <= 0.25} onClick={() => setZoom(zoom - 0.25)}><Minus size={14} /></button>
        <button type="button" className={button} aria-label={ja ? "倍率をリセット" : "Reset zoom"} onClick={() => setZoom(1)}>{zoom * 100}%</button>
        <button type="button" className={button} aria-label={ja ? "拡大" : "Zoom in"} disabled={zoom >= 3} onClick={() => setZoom(zoom + 0.25)}><Plus size={14} /></button>
      </>}
      <button type="button" className={button} onClick={() => setShowSource(!showSource)}>
        {showSource ? <><Network size={14} />{ja ? "図を表示" : "Diagram"}</> : <><Code2 size={14} />{ja ? "ソース" : "Source"}</>}
      </button>
    </figcaption>
    {showSource ? code : diagram.kind === "namespaces" ? <Namespaces items={diagram.namespaces} /> : <>
      <div className="max-h-[65vh] overflow-auto">
        <svg role="img" aria-label={title} width={diagram.width * zoom} height={diagram.height * zoom} viewBox={`0 0 ${diagram.width} ${diagram.height}`} className="mx-auto max-w-none font-mono" fontSize={12} textAnchor="middle">
          <defs><marker id={marker} orient="auto" markerWidth="7" markerHeight="7" refX="7" refY="3.5">
            <path d="M0 0 L7 3.5 L0 7Z" fill="currentColor" className="text-slate-500 dark:text-slate-400" />
          </marker></defs>
          {diagram.edges.map((edge, i) => <polyline key={i} fill="none" stroke="currentColor" strokeWidth={1.5}
            className="text-slate-500 dark:text-slate-400" markerEnd={`url(#${marker})`} points={edge.points.map(p => `${p.x},${p.y}`).join(" ")} />)}
          {diagram.edges.map((edge, i) => <text key={i} x={edge.x} y={edge.y + 4} fill="currentColor"><title>{edge.title}</title>{edge.label}</text>)}
          {diagram.nodes.map((node, i) => <g key={i} transform={`translate(${node.x} ${node.y})`}>
            <title>{node.title}</title>
            <rect x={-node.width / 2} y={-node.height / 2} width={node.width} height={node.height} rx={node.literal ? 5 : 19}
              className={node.literal ? "fill-amber-50 stroke-amber-400 dark:fill-amber-950" : "fill-indigo-50 stroke-indigo-400 dark:fill-indigo-950"} />
            <text y={4} fill="currentColor">{node.label}</text>
          </g>)}
        </svg>
      </div>
      {!!diagram.namespaces.length && <details className="border-t border-gray-200 dark:border-gray-700">
        <summary className="cursor-pointer px-4 py-2 text-xs">{namespaceTitle} ({diagram.namespaces.length})</summary>
        <Namespaces items={diagram.namespaces} />
      </details>}
    </>}
  </figure>;
}
