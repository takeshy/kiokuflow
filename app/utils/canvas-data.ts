export const DEFAULT_NODE_WIDTH = 280;
export const DEFAULT_NODE_HEIGHT = 180;

export type CanvasNodeType = "text" | "file" | "link" | "group";
export type CanvasEdgeSide = "top" | "right" | "bottom" | "left";

export interface CanvasNode {
  id: string;
  type: CanvasNodeType;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
  background?: string;
  backgroundStyle?: "cover" | "ratio" | "repeat";
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasEdgeSide;
  fromEnd?: "none" | "arrow";
  toNode: string;
  toSide?: CanvasEdgeSide;
  toEnd?: "none" | "arrow";
  color?: string;
  label?: string;
}

export interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

function emptyCanvas(): CanvasData {
  return { nodes: [], edges: [] };
}

export function parseCanvas(content: string): CanvasData {
  try {
    const parsed = JSON.parse(content || "{}");
    if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) return emptyCanvas();
    return {
      nodes: parsed.nodes
        .filter((node: Partial<CanvasNode>) => typeof node.id === "string" && typeof node.x === "number" && typeof node.y === "number")
        .map((node: Partial<CanvasNode>) => ({
          id: node.id!,
          type: node.type === "file" || node.type === "link" || node.type === "group" ? node.type : "text",
          x: node.x!,
          y: node.y!,
          width: typeof node.width === "number" ? node.width : DEFAULT_NODE_WIDTH,
          height: typeof node.height === "number" ? node.height : DEFAULT_NODE_HEIGHT,
          color: typeof node.color === "string" ? node.color : undefined,
          text: typeof node.text === "string" ? node.text : undefined,
          file: typeof node.file === "string" ? node.file : undefined,
          subpath: typeof node.subpath === "string" ? node.subpath : undefined,
          url: typeof node.url === "string" ? node.url : undefined,
          label: typeof node.label === "string" ? node.label : undefined,
          background: typeof node.background === "string" ? node.background : undefined,
          backgroundStyle: isBackgroundStyle(node.backgroundStyle) ? node.backgroundStyle : undefined,
        })),
      edges: parsed.edges
        .filter((edge: Partial<CanvasEdge>) => typeof edge.id === "string" && typeof edge.fromNode === "string" && typeof edge.toNode === "string")
        .map((edge: Partial<CanvasEdge>) => ({
          id: edge.id!,
          fromNode: edge.fromNode!,
          fromSide: isSide(edge.fromSide) ? edge.fromSide : undefined,
          fromEnd: isEdgeEnd(edge.fromEnd) ? edge.fromEnd : undefined,
          toNode: edge.toNode!,
          toSide: isSide(edge.toSide) ? edge.toSide : undefined,
          toEnd: isEdgeEnd(edge.toEnd) ? edge.toEnd : undefined,
          color: typeof edge.color === "string" ? edge.color : undefined,
          label: typeof edge.label === "string" ? edge.label : undefined,
        })),
    };
  } catch {
    return emptyCanvas();
  }
}

function isSide(value: unknown): value is CanvasEdgeSide {
  return value === "top" || value === "right" || value === "bottom" || value === "left";
}

export function isEdgeEnd(value: unknown): value is "none" | "arrow" {
  return value === "none" || value === "arrow";
}

export function isBackgroundStyle(value: unknown): value is "cover" | "ratio" | "repeat" {
  return value === "cover" || value === "ratio" || value === "repeat";
}
