import { useState, useCallback, useRef } from "react";
import type { Dispatch, SetStateAction, RefObject } from "react";
import {
  renameCachedFile,
  type CachedTreeNode,
  type CachedRemoteMeta,
} from "~/services/indexeddb-cache";
import { trackWikiRenames } from "~/services/wiki-rename";
import { STORAGE_DRAG_MIME } from "~/types/storage-drag";
import { migrateNewFileId } from "~/utils/file-tree-operations";
import {
  findFullFileName,
  findNodeById,
  collectFilesWithPaths,
  getFolderPath,
  getMoveTargetIssue,
  moveNodeInTree,
} from "~/utils/tree-helpers";
import type { TranslationStrings } from "~/i18n/translations";
import type { UploadFile } from "~/hooks/useFileUpload";

interface UseTreeDragDropParams {
  treeItems: CachedTreeNode[];
  setTreeItems: Dispatch<SetStateAction<CachedTreeNode[]>>;
  rootFolderId: string;
  activeFileId: string | null;
  onSelectFile: (fileId: string, fileName: string, mimeType: string) => void;
  setBusy: (ids: string[]) => void;
  clearBusy: (ids: string[]) => void;
  fetchAndCacheTree: (refresh?: boolean) => Promise<void>;
  updateTreeFromMeta: (metaData: { lastUpdatedAt: string; files: CachedRemoteMeta["files"] }) => Promise<void>;
  importFilesToFolder: (files: File[], folderId: string, options: { expandZip: boolean }) => Promise<void>;
  setExpandedFolders: Dispatch<SetStateAction<Set<string>>>;
  t: (key: keyof TranslationStrings) => string;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}

function remapEmptyFolders(nodes: CachedTreeNode[], oldPath: string, newPath: string): CachedTreeNode[] {
  return nodes.map((node) => ({
    ...node,
    id: `vfolder:${newPath}${getFolderPath(node.id).slice(oldPath.length)}`,
    children: remapEmptyFolders(node.children ?? [], oldPath, newPath),
  }));
}

/**
 * Recursively read all files from a FileSystemDirectoryEntry.
 * Each returned File has its name set to the relative path (e.g. "folder/sub/file.txt").
 */
async function readDirectoryEntries(
  entry: FileSystemDirectoryEntry,
  basePath: string
): Promise<File[]> {
  const reader = entry.createReader();
  const files: File[] = [];

  const readBatch = (): Promise<FileSystemEntry[]> =>
    new Promise((resolve, reject) => reader.readEntries(resolve, reject));

  let batch: FileSystemEntry[];
  do {
    batch = await readBatch();
    for (const item of batch) {
      const itemPath = basePath ? `${basePath}/${item.name}` : item.name;
      if (item.isFile) {
        const file = await new Promise<File>((resolve, reject) =>
          (item as FileSystemFileEntry).file(resolve, reject)
        );
        const uploadFile = new File([file], file.name, { type: file.type, lastModified: file.lastModified }) as UploadFile;
        uploadFile.relativePathForUpload = itemPath;
        files.push(uploadFile);
      } else if (item.isDirectory) {
        const subFiles = await readDirectoryEntries(item as FileSystemDirectoryEntry, itemPath);
        for (const f of subFiles) files.push(f);
      }
    }
  } while (batch.length > 0);

  return files;
}

export function useTreeDragDrop({
  treeItems,
  setTreeItems,
  rootFolderId,
  activeFileId,
  onSelectFile,
  setBusy,
  clearBusy,
  fetchAndCacheTree,
  updateTreeFromMeta,
  importFilesToFolder,
  setExpandedFolders,
  t,
  scrollContainerRef,
}: UseTreeDragDropParams) {
  const [dragOverTree, setDragOverTree] = useState(false);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [draggingItem, setDraggingItem] = useState<{ id: string; parentId: string } | null>(null);
  const dragCounterRef = useRef(0);
  const folderDragCounterRef = useRef<Map<string, number>>(new Map());

  const handleMoveItem = useCallback(
    async (itemId: string, newParentId: string) => {
      const issue = getMoveTargetIssue(treeItems, itemId, newParentId, rootFolderId);
      if (issue) {
        if (issue === "nameConflict") alert(t("fileTree.moveNameConflict"));
        return;
      }

      const links = trackWikiRenames(treeItems, t);
      // Folder move: rename all files under the folder
      if (itemId.startsWith("vfolder:")) {
        const oldFolderPath = getFolderPath(itemId);
        const folderBaseName = oldFolderPath.split("/").pop()!;
        const newParentPath = newParentId === rootFolderId ? "" : getFolderPath(newParentId);
        const newFolderPath = newParentPath ? `${newParentPath}/${folderBaseName}` : folderBaseName;

        // Don't move to same location
        if (newFolderPath === oldFolderPath) return;
        // Prevent dropping into own subtree
        if (newParentId.startsWith("vfolder:") && (getFolderPath(newParentId) + "/").startsWith(oldFolderPath + "/")) return;

        const folderNode = findNodeById(itemId, treeItems);
        if (!folderNode) return;
        // Collect from children so fullPath is relative to (not including) the folder itself
        const files = (folderNode.children ?? []).flatMap((child) => collectFilesWithPaths(child, ""));

        if (files.length === 0) {
          setTreeItems((prev) => moveNodeInTree(prev, itemId, newParentId, rootFolderId, {
            ...folderNode,
            id: `vfolder:${newFolderPath}`,
            children: remapEmptyFolders(folderNode.children ?? [], oldFolderPath, newFolderPath),
          }));
          if (newParentId !== rootFolderId) setExpandedFolders((prev) => new Set(prev).add(newParentId));
          return;
        }

        // Classify files before confirm so we know the count
        const remoteFiles: Array<{ fileId: string; name: string; relativePath: string }> = [];
        const localFiles: Array<typeof files[number]> = [];
        for (const file of files) {
          const relativePath = file.fullPath;
          const newFullName = newFolderPath ? `${newFolderPath}/${relativePath}` : relativePath;
          if (file.id.startsWith("new:")) {
            localFiles.push(file);
          } else {
            remoteFiles.push({ fileId: file.id, name: newFullName, relativePath });
          }
        }

        if (remoteFiles.length >= 2 && !confirm(t("contextMenu.bulkMoveConfirm").replace("{count}", String(remoteFiles.length)))) {
          return;
        }

        const fileIds = files.map((f) => f.id);
        setBusy(fileIds);
        try {
          // Handle local-only files
          for (const file of localFiles) {
            const relativePath = file.fullPath;
            const newFullName = newFolderPath ? `${newFolderPath}/${relativePath}` : relativePath;
            const newTempId = `new:${newFullName}`;
            await migrateNewFileId(file.id, newTempId, newFullName);
            links.add(file.id, newFullName);
            if (activeFileId === file.id) {
              const node = findNodeById(file.id, treeItems);
              onSelectFile(newTempId, relativePath.split("/").pop() || relativePath, node?.mimeType || "text/plain");
            }
          }

          let lastMeta: { lastUpdatedAt: string; files: CachedRemoteMeta["files"] } | null = null;
          if (remoteFiles.length > 0) {
            const res = await fetch("/api/drive/files", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "bulkRename",
                files: remoteFiles.map((f) => ({ fileId: f.fileId, name: f.name })),
              }),
            });
            if (res.ok) {
              const data = await res.json();
              const failedSet = new Set(data.failedFileIds as string[]);
              if (failedSet.size > 0) alert(t("contextMenu.moveFailed"));
              const succeeded = remoteFiles.filter((rf) => !failedSet.has(rf.fileId));
              await Promise.all(succeeded.map((rf) => renameCachedFile(rf.fileId, rf.name)));
              for (const rf of succeeded) links.add(rf.fileId, rf.name);
              if (data.meta) lastMeta = data.meta;
            } else {
              alert(t("contextMenu.moveFailed"));
            }
          }

          if (newParentId !== rootFolderId) {
            setExpandedFolders((prev) => {
              const next = new Set(prev);
              next.add(newParentId);
              next.add(`vfolder:${newFolderPath}`);
              return next;
            });
          }
          if (lastMeta) {
            await updateTreeFromMeta(lastMeta);
          } else {
            await fetchAndCacheTree();
          }
        } catch {
          alert(t("contextMenu.moveFailed"));
        } finally {
          clearBusy(fileIds);
          await links.apply();
        }
        return;
      }

      // File move
      // Find current full file name in tree
      const currentName = findFullFileName(itemId, treeItems, "");
      if (!currentName) return;

      // Get just the base file name (last segment)
      const baseName = currentName.split("/").pop()!;

      // Determine new path prefix
      const newFolderPath = newParentId === rootFolderId ? "" : getFolderPath(newParentId);
      const newFullName = newFolderPath ? `${newFolderPath}/${baseName}` : baseName;

      // Don't rename to same name
      if (newFullName === currentName) return;

      setBusy([itemId]);
      try {
        if (itemId.startsWith("new:")) {
          // Local-only file: migrate to new ID reflecting the new path
          const newTempId = `new:${newFullName}`;
          await migrateNewFileId(itemId, newTempId, newFullName);
          links.add(itemId, newFullName);
          if (newParentId !== rootFolderId) {
            setExpandedFolders((prev) => new Set(prev).add(newParentId));
          }
          const node = findNodeById(itemId, treeItems);
          if (activeFileId === itemId) {
            onSelectFile(newTempId, baseName, node?.mimeType || "text/plain");
          }
          if (node) {
            setTreeItems((prev) => moveNodeInTree(prev, itemId, newParentId, rootFolderId, {
              ...node, id: newTempId, name: baseName,
            }));
          }
        } else {
          const res = await fetch("/api/drive/files", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "bulkRename",
              files: [{ fileId: itemId, name: newFullName }],
            }),
          });
          if (res.ok) {
            if (newParentId !== rootFolderId) {
              setExpandedFolders((prev) => new Set(prev).add(newParentId));
            }
            const data = await res.json();
            const failedSet = new Set(data.failedFileIds as string[]);
            if (failedSet.has(itemId)) {
              alert(t("contextMenu.moveFailed"));
            } else {
              await renameCachedFile(itemId, newFullName);
              links.add(itemId, newFullName);
            }
            if (data.meta) {
              await updateTreeFromMeta(data.meta);
            } else {
              await fetchAndCacheTree();
            }
          } else {
            alert(t("contextMenu.moveFailed"));
          }
        }
      } catch {
        alert(t("contextMenu.moveFailed"));
      } finally {
        clearBusy([itemId]);
        await links.apply();
      }
    },
    [treeItems, rootFolderId, fetchAndCacheTree, updateTreeFromMeta, setBusy, clearBusy, t, activeFileId, onSelectFile, setTreeItems, setExpandedFolders]
  );

  const handleMoveMultipleItems = useCallback(
    async (itemIds: string[], newParentId: string) => {
      const links = trackWikiRenames(treeItems, t);
      // Filter out folders — only move files
      const fileIds = itemIds.filter((id) => !id.startsWith("vfolder:"));
      if (fileIds.length === 0) return;

      // Don't drop on self
      if (fileIds.length === 1 && fileIds[0] === newParentId) return;

      const newFolderPath = newParentId === rootFolderId ? "" : getFolderPath(newParentId);

      // Classify files into local and remote
      const localFiles: Array<{ id: string; baseName: string; currentName: string }> = [];
      const remoteFiles: Array<{ fileId: string; name: string; baseName: string }> = [];
      for (const id of fileIds) {
        const currentName = findFullFileName(id, treeItems, "");
        if (!currentName) continue;
        const baseName = currentName.split("/").pop()!;
        const newFullName = newFolderPath ? `${newFolderPath}/${baseName}` : baseName;
        if (newFullName === currentName) continue; // same location
        if (id.startsWith("new:")) {
          localFiles.push({ id, baseName, currentName });
        } else {
          remoteFiles.push({ fileId: id, name: newFullName, baseName });
        }
      }

      const totalCount = localFiles.length + remoteFiles.length;
      if (totalCount === 0) return;

      if (totalCount >= 2 && !confirm(t("contextMenu.bulkMoveConfirm").replace("{count}", String(totalCount)))) {
        return;
      }

      const allIds = [...localFiles.map((f) => f.id), ...remoteFiles.map((f) => f.fileId)];
      setBusy(allIds);
      try {
        // Handle local-only files
        for (const file of localFiles) {
          const newFullName = newFolderPath ? `${newFolderPath}/${file.baseName}` : file.baseName;
          const newTempId = `new:${newFullName}`;
          await migrateNewFileId(file.id, newTempId, newFullName);
          links.add(file.id, newFullName);
          if (activeFileId === file.id) {
            const node = findNodeById(file.id, treeItems);
            onSelectFile(newTempId, file.baseName, node?.mimeType || "text/plain");
          }
        }

        // Handle remote files with single bulkRename call
        let lastMeta: { lastUpdatedAt: string; files: CachedRemoteMeta["files"] } | null = null;
        if (remoteFiles.length > 0) {
          const res = await fetch("/api/drive/files", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "bulkRename",
              files: remoteFiles.map((f) => ({ fileId: f.fileId, name: f.name })),
            }),
          });
          if (res.ok) {
            const data = await res.json();
            const failedSet = new Set(data.failedFileIds as string[]);
            if (failedSet.size > 0) alert(t("contextMenu.moveFailed"));
            const succeeded = remoteFiles.filter((rf) => !failedSet.has(rf.fileId));
            await Promise.all(succeeded.map((rf) => renameCachedFile(rf.fileId, rf.name)));
            for (const rf of succeeded) links.add(rf.fileId, rf.name);
            if (data.meta) lastMeta = data.meta;
          } else {
            alert(t("contextMenu.moveFailed"));
          }
        }

        if (newParentId !== rootFolderId) {
          setExpandedFolders((prev) => new Set(prev).add(newParentId));
        }
        if (lastMeta) {
          await updateTreeFromMeta(lastMeta);
        } else {
          await fetchAndCacheTree();
        }
      } catch {
        alert(t("contextMenu.moveFailed"));
      } finally {
        clearBusy(allIds);
        await links.apply();
      }
    },
    [treeItems, rootFolderId, fetchAndCacheTree, updateTreeFromMeta, setBusy, clearBusy, t, activeFileId, onSelectFile, setExpandedFolders]
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent, folderId: string) => {
      const resetDragState = () => {
        setDragOverTree(false);
        setDragOverFolderId(null);
        setDraggingItem(null);
        document.body.classList.remove("tree-dragging");
        dragCounterRef.current = 0;
        folderDragCounterRef.current.clear();
      };

      // A payload dragged from the My Drive shelf is a cross-mount import that
      // the IDE shell handles. Let it bubble: swallowing it here (the drop
      // below stops propagation) made the drop look like it did nothing.
      if (e.dataTransfer.types.includes(STORAGE_DRAG_MIME)) {
        resetDragState();
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      resetDragState();

      // Internal tree node move — multi-select first
      const multiNodeIds = e.dataTransfer.getData("application/x-tree-node-ids");
      if (multiNodeIds) {
        try {
          const ids = JSON.parse(multiNodeIds) as string[];
          if (ids.length > 0) {
            await handleMoveMultipleItems(ids, folderId);
            return;
          }
        } catch { /* fall through to single */ }
      }

      const nodeId = e.dataTransfer.getData("application/x-tree-node-id");
      if (nodeId) {
        await handleMoveItem(nodeId, folderId);
        return;
      }

      // External file upload — detect directories via DataTransfer items API
      let files: File[];
      const items = Array.from(e.dataTransfer.items);
      const fileEntries = items.filter((item) => item.kind === "file");
      const entries = fileEntries.map((item) => item.webkitGetAsEntry?.());
      const hasDirectory = entries.some((entry) => entry?.isDirectory);

      if (hasDirectory) {
        files = [];
        for (let i = 0; i < fileEntries.length; i++) {
          const entry = entries[i];
          if (entry?.isDirectory) {
            const dirFiles = await readDirectoryEntries(
              entry as FileSystemDirectoryEntry,
              entry.name
            );
            for (const f of dirFiles) files.push(f);
          } else {
            const file = fileEntries[i].getAsFile();
            if (file) files.push(file);
          }
        }
      } else {
        files = Array.from(e.dataTransfer.files);
      }
      if (files.length === 0) return;

      await importFilesToFolder(files, folderId, { expandZip: false });
    },
    [importFilesToFolder, handleMoveItem, handleMoveMultipleItems]
  );

  const handleTreeDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const isInternal = e.dataTransfer.types.includes("application/x-tree-node-id") || e.dataTransfer.types.includes("application/x-tree-node-ids");
    // A My Drive shelf payload starts with effectAllowed = "move"; answering
    // "copy" is not an allowed effect, so the browser cancels the drop and no
    // drop event ever fires. Only OS file drags (effectAllowed "all") get
    // "copy".
    const isMountTransfer = e.dataTransfer.types.includes(STORAGE_DRAG_MIME);
    e.dataTransfer.dropEffect = isInternal || isMountTransfer ? "move" : "copy";

    // Auto-scroll when dragging near edges of the scroll container
    const container = scrollContainerRef.current;
    if (container) {
      const rect = container.getBoundingClientRect();
      const threshold = 40;
      const y = e.clientY;
      if (y - rect.top < threshold) {
        const proximity = Math.max(1, threshold - (y - rect.top));
        container.scrollTop -= Math.ceil(proximity / 5);
      } else if (rect.bottom - y < threshold) {
        const proximity = Math.max(1, threshold - (rect.bottom - y));
        container.scrollTop += Math.ceil(proximity / 5);
      }
    }
  }, [scrollContainerRef]);

  const handleTreeDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current++;
    if (dragCounterRef.current === 1) {
      setDragOverTree(true);
    }
  }, []);

  const handleTreeDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setDragOverTree(false);
    }
  }, []);

  const handleFolderDragEnter = useCallback(
    (e: React.DragEvent, folderId: string) => {
      e.preventDefault();
      e.stopPropagation();
      const map = folderDragCounterRef.current;
      map.set(folderId, (map.get(folderId) || 0) + 1);
      if (map.get(folderId) === 1) {
        setDragOverFolderId(folderId);
      }
    },
    []
  );

  const handleFolderDragLeave = useCallback(
    (e: React.DragEvent, folderId: string) => {
      e.preventDefault();
      e.stopPropagation();
      const map = folderDragCounterRef.current;
      const count = (map.get(folderId) || 1) - 1;
      map.set(folderId, count);
      if (count === 0) {
        setDragOverFolderId((prev) => (prev === folderId ? null : prev));
      }
    },
    []
  );

  return {
    dragOverTree,
    dragOverFolderId,
    draggingItem,
    setDraggingItem,
    handleMoveItem,
    handleDrop,
    handleTreeDragOver,
    handleTreeDragEnter,
    handleTreeDragLeave,
    handleFolderDragEnter,
    handleFolderDragLeave,
  };
}
