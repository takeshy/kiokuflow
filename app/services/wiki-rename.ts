import type { TranslationStrings } from "~/i18n/translations";
import { flattenTree } from "~/utils/file-tree-operations";
import { wikiLinkRewriter } from "~/utils/wiki-rename";
import { processDriveEvent } from "~/utils/drive-file-local";
import { activeProjectMountKey, getCachedFile, type CachedTreeNode } from "./indexeddb-cache";
import { replaceCachedNote } from "./indexeddb-cache-drive";
import { replaceCachedProjectNote } from "./storage-cache";
import { assertMarkdownDraftsSaved } from "./open-markdown-drafts";
import { queueCacheSave } from "./cache-save-queue";
import { isEncryptedFile } from "./crypto-core";

// Record only successful operations by their original IDs. Each cached note
// is scanned once even when hundreds of files change paths together.
export function trackWikiRenames(tree: CachedTreeNode[], t?: (key: keyof TranslationStrings) => string) {
  const mount = activeProjectMountKey();
  const renamed = new Map<string, string>();
  return {
    add(id: string, path: string) {
      renamed.set(id, path);
    },
    async apply() {
      if (!renamed.size || activeProjectMountKey() !== mount) return;
      const files = flattenTree(tree, "");
      const rewrite = wikiLinkRewriter(files, renamed);
      const paths = new Map<string, string>();
      for (const file of files) {
        const path = renamed.get(file.id) ?? file.path;
        const id = mount ? path : file.id.startsWith("new:") ? "new:" + path : file.id;
        if (/\.md$/i.test(path)) paths.set(id, path);
      }
      // Read only Markdown records, in batches, without loading cached media.
      const skipped: string[] = [];
      const ids = [...paths.keys()];
      for (let offset = 0; offset < ids.length; offset += 64) {
        if (activeProjectMountKey() !== mount) return;
        const batch = await Promise.all(ids.slice(offset, offset + 64).map(id => getCachedFile(id)));
        for (const cached of batch) {
          if (!cached || cached.encoding || !cached.content?.includes("[[") || isEncryptedFile(cached.content)) continue;
          const { fileId, content: before } = cached;
          const path = paths.get(fileId)!;
          const canWrite = () => {
            if (activeProjectMountKey() !== mount) return false;
            try {
              assertMarkdownDraftsSaved(fileId, before);
              return true;
            } catch {
              return false;
            }
          };
          try {
            const content = rewrite(before);
            if (content === before) continue;
            await queueCacheSave(fileId, async () => {
              const changed = mount
                ? await replaceCachedProjectNote(mount, fileId, before, content, canWrite)
                : await replaceCachedNote(fileId, path, before, content, canWrite);
              if (!changed || !canWrite()) {
                skipped.push(path);
              } else if (typeof window !== "undefined") {
                await processDriveEvent({ type: "updated", fileId, fileName: path, content });
              }
            });
          } catch (error) {
            console.error("Wiki link update failed", error);
            skipped.push(path);
          }
        }
      }
      if (skipped.length && t && mount === activeProjectMountKey()) {
        alert([t("contextMenu.wikiUpdateSkipped"), ...skipped].join("\n"));
      }
    },
  };
}
