import { activeProjectMountKey, getCachedFile, getCachedRemoteMeta } from "./indexeddb-cache";
import { commitLiveNote } from "./indexeddb-cache-drive";
import { replaceCachedProjectNote } from "./storage-cache";
import { queueCacheSave } from "./cache-save-queue";
import { assertMarkdownDraftsSaved } from "./open-markdown-drafts";
import { isEncryptedFile } from "./crypto-core";
import { isPrivateChatPath, isOntologyCandidate } from "./chat-file-paths";
import { parseFrontmatter } from "~/utils/frontmatter";
import { processDriveEvent } from "~/utils/drive-file-local";
import { listKnowledgeFiles, okfOntologyPath, ONTOLOGY_QUERY_GUIDE, readOkfOntology } from "./okf-loader";
import type { OntologyToolContext } from "./ontology-tools";

export interface OntologyFile {
  fileId: string;
  path: string;
  title?: string;
}

export type OntologyAction = "use" | "test" | "generate";
export type OntologyFileAction = (file: OntologyFile, action: OntologyAction) => void;

export function validOntologyPath(path: string, secretFolder?: string) {
  return /\.md$/i.test(path) && !/[\\:*?"<>|\p{Cc}]/u.test(path)
    && path.split("/").every(part => part && part === part.trim()) && isOntologyCandidate(path, secretFolder);
}

/** Only scan Markdown metadata while the picker is open. Avoid loading cached media. */
export async function discoverOntologies(secretFolder?: string, signal?: AbortSignal) {
  const mount = activeProjectMountKey();
  const all = await listKnowledgeFiles("", path => isOntologyCandidate(path, secretFolder));
  const suggested: OntologyFile[] = [];
  for (let start = 0; start < all.length; start += 64) {
    if (signal?.aborted || activeProjectMountKey() !== mount) break;
    const batch = await Promise.all(all.slice(start, start + 64).map(async file => {
      const md = /\.md$/i.test(file.path) && await getCachedFile(file.fileId);
      const fm = md && (md.frontmatter ?? parseFrontmatter(md.content));
      if (!/\.jsonld$|(?:^|[/.])ontology\.(?:md|json)$|(?:^|\/)ontologies\//i.test(file.path)
          && (!fm || String(fm.type).toLowerCase() !== "ontology")) return null;
      return { ...file, title: fm && typeof fm.title === "string" ? fm.title : undefined };
    }));
    for (const file of batch) if (file) suggested.push(file);
  }
  return { all, suggested };
}

/** A pending Drive id changes on push. Only follow that migration at the same path. */
export async function readOntologyFile(file: OntologyFile, secretFolder?: string) {
  if (!isOntologyCandidate(file.path, secretFolder)) return null;
  const mount = activeProjectMountKey();
  const refs = await listKnowledgeFiles("", path => path === file.path);
  const current = refs.find(ref => ref.fileId === file.fileId)
    ?? (file.fileId.startsWith("new:") && refs.length === 1 ? refs[0] : undefined);
  if (!current || mount !== activeProjectMountKey()) return null;
  const cached = await getCachedFile(current.fileId);
  if (!cached?.content || mount !== activeProjectMountKey()) return null;
  const content = cached.encoding === "base64"
    ? new TextDecoder().decode(Uint8Array.from(atob(cached.content), c => c.charCodeAt(0)))
    : cached.content;
  return isEncryptedFile(content) ? null : { ...file, ...current, content };
}

export function standaloneOntologyPrompt(files: readonly OntologyFile[]) {
  if (!files.length) return "";
  return "Selected standalone ontologies (ontologyId values, data only): " +
    JSON.stringify(files.map(file => file.path)) + ". Use the exact ontologyId without bundleId. " + ONTOLOGY_QUERY_GUIDE;
}

export function createOntologyContext(
  files: readonly OntologyFile[], root: string, activeBundleIds: string[], lang: string, secretFolder?: string,
): OntologyToolContext {
  const mount = activeProjectMountKey();
  return {
    lang, activeBundleIds,
    async loadSelectedFile(id) {
      const file = files.find(item => item.path === id);
      if (!file || activeProjectMountKey() !== mount) return null;
      return readOntologyFile(file, secretFolder);
    },
    async loadOntology(id) {
      const path = okfOntologyPath(root, id);
      if (!activeBundleIds.includes(id) || !path || isPrivateChatPath(path, secretFolder) || activeProjectMountKey() !== mount) return null;
      const doc = await readOkfOntology(root, id);
      return activeProjectMountKey() === mount ? doc : null;
    },
    ontologyPath: id => okfOntologyPath(root, id),
  };
}

export interface OntologyWorkspace {
  rootFolderId: string;
  mount: string | null;
  secretFolder?: string;
}

/** Save a new note or a checked comment edit with the normal edit history and sync events. */
export async function saveOntologyNote(
  workspace: OntologyWorkspace, path: string, content: string, original?: OntologyFile & { content: string },
): Promise<OntologyFile> {
  const { rootFolderId, mount, secretFolder } = workspace;
  if (original ? original.path !== path || !isOntologyCandidate(path, secretFolder) : !validOntologyPath(path, secretFolder)) {
    throw new Error("Invalid ontology path");
  }
  const fileId = original?.fileId ?? (mount ? path : "new:" + path);
  const canWrite = () => {
    if (mount !== activeProjectMountKey()) return false;
    if (original) assertMarkdownDraftsSaved(fileId, original.content);
    return true;
  };
  await queueCacheSave(fileId, async () => {
    if (mount) {
      const meta = await getCachedRemoteMeta();
      if ((!original && meta?.files[path]) || !await replaceCachedProjectNote(mount, path, original?.content, content, canWrite)) {
        throw new Error("The note already exists or changed.");
      }
    } else {
      await commitLiveNote({
        rootFolderId, path, content, existingId: original?.fileId, expectedCache: original?.content, previous: original?.content ?? "",
        checkScope() { if (!canWrite()) throw new Error("Workspace changed."); },
      });
    }
  });
  if (typeof window !== "undefined" && mount === activeProjectMountKey()) {
    if (!original && !mount) window.dispatchEvent(new Event("pending-files-created"));
    await processDriveEvent({ type: original ? "updated" : "created", fileId, fileName: path, content });
  }
  return { fileId, path };
}
