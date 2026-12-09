import type { FileExplorerData } from "./types";

function isWorkflowFile(item: unknown): item is FileExplorerData {
  return !!item && typeof item === "object" && "data" in item && typeof item.data === "string" &&
    "contentType" in item && (item.contentType === "binary" || item.contentType === "text");
}

export function parseLocalSaveSource(source: string, path: string): unknown {
  try {
    const parsed: unknown = JSON.parse(source);
    if (isWorkflowFile(parsed) || (Array.isArray(parsed) && parsed.every(isWorkflowFile))) return parsed;
  } catch { /* Local workflows can save plain text as well as file variables. */ }
  const extension = path.split("/").at(-1)?.split(".").slice(1).pop();
  const mimeTypes: Record<string, string> = { html: "text/html", yaml: "text/yaml", yml: "text/yaml", json: "application/json" };
  return { data: source, contentType: "text", mimeType: mimeTypes[extension ?? ""] ?? "text/plain" };
}

export function driveSaveTargets(value: unknown, path: string) {
  const files: unknown[] = Array.isArray(value) ? value : [value];
  if (files.length > 1 && !path.endsWith("/")) throw new Error("Use a directory ending in / to save multiple files.");
  const seen = new Set<string>();
  return files.map(item => {
    if (!isWorkflowFile(item)) throw new Error("Invalid workflow file.");
    const file = item;
    let name = path;
    if (name.endsWith("/")) {
      const leaf = file.basename || file.name;
      if (!leaf || /[/\\:\p{Cc}]/u.test(leaf) || /^\.{1,2}$/.test(leaf)) throw new Error("Invalid output filename.");
      name += leaf;
    }
    if (!/\.[^/]+$/.test(name) && file.extension) {
      if (!/^[\w-]+$/.test(file.extension)) throw new Error("Invalid output extension.");
      name += "." + file.extension;
    }
    if (seen.has(name.toLowerCase())) throw new Error("Duplicate output path: " + name);
    seen.add(name.toLowerCase());
    return { file, name };
  });
}
