import type { McpAppResult } from "~/types/settings";
import type { FileExplorerData } from "./types";

interface Resource { uri?: string; mimeType?: string; text?: string; blob?: string }
const extensions: Record<string, string> = {
  "image/jpeg": "jpg", "image/svg+xml": "svg", "application/pdf": "pdf", "application/json": "json",
  "audio/mpeg": "mp3", "text/plain": "txt", "text/csv": "csv", "text/html": "html", "text/markdown": "md",
};
// Resource names come from the server. Only a filename may enter a workflow destination.
function basename(value?: string) {
  return value?.split(/[\\/]/).pop()?.replace(/[<>:"|?*\p{Cc}]/gu, "-").replace(/^[. ]+|[. ]+$/g, "") || "";
}

function resourceName(uri?: string) {
  if (!uri) return "";
  try {
    const url = new URL(uri);
    return basename(decodeURIComponent(url.pathname.split("/").pop() || url.hostname));
  } catch {
    return "";
  }
}

export function mcpOutputFile(resource: Resource, fallback: string, suggestedName?: string): FileExplorerData {
  const binary = typeof resource.blob === "string";
  const data = binary ? resource.blob : resource.text;
  if (typeof data !== "string") throw new Error("MCP resource has no file contents.");
  const mimeType = resource.mimeType || (binary ? "application/octet-stream" : "text/plain");
  const mediaType = mimeType.split(";")[0].trim().toLowerCase();
  const suggested = basename(suggestedName);
  const filename = suggested.includes(".") ? suggested : resourceName(resource.uri) || suggested || fallback;
  const dot = filename.lastIndexOf(".");
  const name = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot + 1) : extensions[mediaType] ||
    /^(?:image|audio|video)\/([a-z0-9]+)$/.exec(mediaType)?.[1] || (binary ? "bin" : "txt");
  const path = name + "." + extension;
  return { path, basename: path, name, extension, mimeType, contentType: binary ? "binary" : "text", data };
}

export async function mcpOutputFiles(
  result: McpAppResult, read: (uri: string) => Promise<Resource[]>,
) {
  const files: FileExplorerData[] = [];
  const add = (resource: Resource, suggestedName?: string) =>
    files.push(mcpOutputFile(resource, `mcp-file-${files.length + 1}`, suggestedName));
  for (const block of result.content) {
    if (block.type === "image" || block.type === "audio") add({ mimeType: block.mimeType, blob: block.data });
    else if (block.type === "resource" && block.resource) add(block.resource);
    else if (block.type === "resource_link" && block.uri) {
      const contents = await read(block.uri);
      if (!contents.length) throw new Error(`No resource contents returned for ${block.uri}`);
      for (const resource of contents) {
        add({ ...resource, mimeType: resource.mimeType || block.mimeType }, contents.length === 1 ? block.name : undefined);
      }
    }
  }
  return files;
}
