import { isSyncExcludedPath } from "./sync-client-utils";

export function isPrivateChatPath(path: string, secretFolder = "Secrets") {
  const name = path.replace(/^\/+/, "");
  const secrets = secretFolder.replace(/^\/+|\/+$/g, "") || "Secrets";
  return name.split("/").some(part => part.startsWith(".") || part === "..")
    || /^(settings\.json|_?encrypted-auth\.json|_sync-meta\.json)$/i.test(name)
    || /\.encrypted$/i.test(name) || name === secrets || name.startsWith(`${secrets}/`);
}

export function isOntologyCandidate(path: string, secretFolder?: string) {
  return /\.(md|jsonld|json)$/i.test(path) && !isPrivateChatPath(path, secretFolder) && !isSyncExcludedPath(path);
}
