import { useState, useCallback, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import {
  getCachedFile,
  setCachedFile,
  getLocallyModifiedFileIds,
  setCachedRemoteMeta,
  getLocalSyncMeta,
  setLocalSyncMeta,
  activeProjectMountParam,
  type CachedTreeNode,
} from "~/services/indexeddb-cache";
import { addDriveDraft } from "~/services/indexeddb-cache-drive";
import { saveLocalEdit } from "~/services/edit-history-local";
import { recordUploads } from "~/services/upload-cache";
import { LARGE_FILE_CACHE_THRESHOLD, shouldTreatAsBinaryFile } from "~/services/sync-client-utils";
import { findFileByPath } from "~/utils/file-tree-operations";
import { findFullFileName, getCreateFileDirectory } from "~/utils/tree-helpers";
import type { TranslationStrings } from "~/i18n/translations";
import type { UploadFile, UploadReturn } from "~/hooks/useFileUpload";
import { getUploadFileName } from "~/hooks/useFileUpload";
import { fileToBase64 } from "~/utils/file-bytes";

interface UseTreeFileCreateParams {
  treeItems: CachedTreeNode[];
  setTreeItems: Dispatch<SetStateAction<CachedTreeNode[]>>;
  rootFolderId: string;
  selectedFolderId: string | null;
  activeFileId: string | null;
  onSelectFile: (fileId: string, fileName: string, mimeType: string) => void;
  upload: (files: File[], folderId: string, namePrefix?: string, replaceMap?: Record<string, string>) => Promise<UploadReturn>;
  setExpandedFolders: Dispatch<SetStateAction<Set<string>>>;
  setSelectedFolderId: Dispatch<SetStateAction<string | null>>;
  fetchAndCacheTree: (refresh?: boolean) => Promise<void>;
  t: (key: keyof TranslationStrings) => string;
}

function normalizeImportPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

function withUploadRelativePath(file: File, relativePath: string): File {
  const uploadFile = file as UploadFile;
  uploadFile.relativePathForUpload = normalizeImportPath(relativePath) || file.name;
  return uploadFile;
}

function folderPathFromId(folderId: string | null | undefined): string {
  return folderId?.startsWith("vfolder:") ? folderId.slice("vfolder:".length) : "";
}

function extractGoogleWorkspaceFileId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const patterns = [
    /\/document\/d\/([a-zA-Z0-9_-]+)/,
    /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/,
    /[?&]id=([a-zA-Z0-9_-]+)/,
  ];
  for (const pattern of patterns) {
    const match = trimmed.match(pattern);
    if (match?.[1]) return match[1];
  }

  return /^[a-zA-Z0-9_-]{20,}$/.test(trimmed) ? trimmed : null;
}

async function loadGooglePickerApi(): Promise<void> {
  const existing = window as typeof window & { gapi?: { load: (api: string, callback: () => void) => void } };
  if (existing.gapi) {
    await new Promise<void>((resolve) => existing.gapi!.load("picker", resolve));
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load Google API script"));
    document.head.appendChild(script);
  });

  const loaded = window as typeof window & { gapi?: { load: (api: string, callback: () => void) => void } };
  await new Promise<void>((resolve, reject) => {
    if (!loaded.gapi) {
      reject(new Error("Google API script did not initialize"));
      return;
    }
    loaded.gapi.load("picker", resolve);
  });
}

function mimeTypeFromImportPath(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase();
  const map: Record<string, string> = {
    md: "text/markdown",
    txt: "text/plain",
    json: "application/json",
    canvas: "application/json",
    yaml: "text/yaml",
    yml: "text/yaml",
    base: "text/yaml",
    js: "application/javascript",
    ts: "application/typescript",
    css: "text/css",
    html: "text/html",
    xml: "text/xml",
    csv: "text/csv",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    pdf: "application/pdf",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    mp4: "video/mp4",
    webm: "video/webm",
  };
  return ext ? map[ext] || "application/octet-stream" : "application/octet-stream";
}

export function useTreeFileCreate({
  treeItems,
  setTreeItems,
  rootFolderId,
  selectedFolderId,
  activeFileId,
  onSelectFile,
  upload,
  setExpandedFolders,
  setSelectedFolderId,
  fetchAndCacheTree,
  t,
}: UseTreeFileCreateParams) {
  const [createFileDialog, setCreateFileDialog] = useState<{
    open: boolean; directory: string; name: string; ext: string; customExt: string; addDateTime: boolean; addLocation: boolean;
  }>({ open: false, directory: "", name: "", ext: ".md", customExt: "", addDateTime: false, addLocation: false });

  const creating = useRef(false);
  const [openingFileDialog, setOpeningFileDialog] = useState(false);
  const [createStage, setCreateStage] = useState<"location" | "saving" | null>(null);
  const skipLocation = useRef<(() => void) | null>(null);

  const [folderDialog, setFolderDialog] = useState<{ open: boolean; name: string; targetFolderId: string | null }>({ open: false, name: "", targetFolderId: null });

  const handleCreateFolder = useCallback(() => {
    setFolderDialog({ open: true, name: "", targetFolderId: selectedFolderId });
  }, [selectedFolderId]);

  const handleCreateFolderSubmit = useCallback(() => {
    const name = folderDialog.name.trim();
    if (!name) return;
    const targetId = folderDialog.targetFolderId;
    setFolderDialog({ open: false, name: "", targetFolderId: null });

    // Determine parent path from the folder selected when the dialog was opened
    const parentPath = targetId?.startsWith("vfolder:")
      ? targetId.slice("vfolder:".length)
      : "";
    const folderPath = parentPath ? `${parentPath}/${name}` : name;
    const folderId = `vfolder:${folderPath}`;

    // Add virtual folder node to tree locally
    const newFolder: CachedTreeNode = {
      id: folderId,
      name,
      mimeType: "application/vnd.google-apps.folder",
      isFolder: true,
      children: [],
    };

    setTreeItems((prev) => {
      if (!parentPath) {
        // Add to root
        return [...prev, newFolder].sort((a, b) => {
          if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      }
      // Add into the parent virtual folder
      const insertIntoFolder = (nodes: CachedTreeNode[]): CachedTreeNode[] =>
        nodes.map((n) => {
          if (n.id === targetId && n.children) {
            return {
              ...n,
              children: [...n.children, newFolder].sort((a, b) => {
                if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
                return a.name.localeCompare(b.name);
              }),
            };
          }
          if (n.children) {
            return { ...n, children: insertIntoFolder(n.children) };
          }
          return n;
        });
      return insertIntoFolder(prev);
    });

    // Expand parent and the new folder
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (targetId) next.add(targetId);
      next.add(folderId);
      return next;
    });
    setSelectedFolderId(folderId);
  }, [folderDialog, setTreeItems, setExpandedFolders, setSelectedFolderId]);

  const handleCreateFile = useCallback(async () => {
    if (creating.current || openingFileDialog || createFileDialog.open) return;
    const saved = localStorage.getItem("createFileOptions");
    const opts = saved ? JSON.parse(saved) : {};
    let cachedName: string | undefined;
    if (!selectedFolderId && activeFileId && !findFullFileName(activeFileId, treeItems, "")) {
      setOpeningFileDialog(true);
      try {
        cachedName = (await getCachedFile(activeFileId))?.fileName;
      } finally {
        setOpeningFileDialog(false);
      }
    }
    const directory = getCreateFileDirectory(treeItems, selectedFolderId, activeFileId, cachedName);
    setCreateFileDialog({ open: true, directory, name: "", ext: ".md", customExt: "", addDateTime: !!opts.addDateTime, addLocation: !!opts.addLocation });
  }, [treeItems, selectedFolderId, activeFileId, openingFileDialog, createFileDialog.open]);

  const expandZipFiles = useCallback(async (files: File[]): Promise<File[]> => {
    const imported: File[] = [];
    for (const file of files) {
      if (!file.name.toLowerCase().endsWith(".zip")) {
        const relativePath = normalizeImportPath(getUploadFileName(file));
        imported.push(withUploadRelativePath(file, relativePath));
        continue;
      }

      const JSZip = (await import("jszip")).default;
      const zip = await JSZip.loadAsync(file);
      for (const [entryPath, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        const normalizedPath = normalizeImportPath(entryPath);
        if (!normalizedPath || normalizedPath.startsWith("__MACOSX/") || normalizedPath.endsWith("/.DS_Store")) continue;
        const blob = await entry.async("blob");
        const extracted = new File([blob], normalizedPath.split("/").pop() || normalizedPath, {
          type: mimeTypeFromImportPath(normalizedPath),
        });
        imported.push(withUploadRelativePath(extracted, normalizedPath));
      }
    }
    return imported;
  }, []);

  const importFilesToFolder = useCallback(async (
    inputFiles: File[],
    targetFolderId: string | null | undefined,
    options?: { expandZip?: boolean },
  ) => {
    if (inputFiles.length === 0) return;

    let files: File[];
    try {
      files = options?.expandZip === false
        ? inputFiles.map((file) => withUploadRelativePath(file, normalizeImportPath(getUploadFileName(file))))
        : await expandZipFiles(inputFiles);
    } catch {
      alert(t("contextMenu.importFailed"));
      return;
    }
    if (files.length === 0) return;

    const namePrefix = folderPathFromId(targetFolderId) || undefined;
    const seenImportPaths = new Set<string>();
    const duplicateImportPaths = new Set<string>();
    for (const file of files) {
      const uploadName = getUploadFileName(file);
      const fullPath = namePrefix ? `${namePrefix}/${uploadName}` : uploadName;
      if (seenImportPaths.has(fullPath)) {
        duplicateImportPaths.add(fullPath);
      } else {
        seenImportPaths.add(fullPath);
      }
    }
    if (duplicateImportPaths.size > 0) {
      const names = Array.from(duplicateImportPaths).join(", ");
      alert(t("contextMenu.importDuplicatePaths").replace("{name}", names));
      return;
    }

    // Check for duplicates
    const duplicates: { file: File; existing: CachedTreeNode; uploadName: string; fullPath: string }[] = [];
    for (const file of files) {
      const uploadName = getUploadFileName(file);
      const fullPath = namePrefix ? `${namePrefix}/${uploadName}` : uploadName;
      const existing = findFileByPath(treeItems, fullPath);
      if (existing) duplicates.push({ file, existing, uploadName, fullPath });
    }
    if (duplicates.length > 0) {
      const names = duplicates.map((d) => d.fullPath).join(", ");
      const msg = t("contextMenu.fileAlreadyExists").replace("{name}", names);
      if (!confirm(msg)) return;
    }

    const mount = activeProjectMountParam();
    // Keep small text replacements local-first. Large replacements must use
    // the same direct upload as binary files, without reading the file first.
    const textDuplicates = duplicates.filter(d => d.file.size <= LARGE_FILE_CACHE_THRESHOLD
      && !shouldTreatAsBinaryFile(d.fullPath, d.existing.mimeType));
    const localFiles = new Set(textDuplicates.map(d => d.file));
    const replacements = duplicates.filter(d => !localFiles.has(d.file));
    const largeReplacements = replacements.filter(d => d.file.size > LARGE_FILE_CACHE_THRESHOLD);
    if (largeReplacements.length) {
      const dirty = await getLocallyModifiedFileIds();
      const blocked = largeReplacements.find(d => dirty.has(d.existing.id) || d.existing.id.startsWith("new:"));
      if (blocked) {
        alert(t("contextMenu.importNeedsSync").replace("{name}", blocked.fullPath));
        return;
      }
    }

    // Text duplicates: local cache update only
    for (const { file, existing, fullPath } of textDuplicates) {
      const content = await file.text();
      const rawContentBase64 = await fileToBase64(file);
      const saved = await saveLocalEdit(existing.id, fullPath, content);
      if (!saved) continue;
      const existingCache = await getCachedFile(existing.id);
      await setCachedFile({
        fileId: existing.id,
        content,
        rawContentBase64,
        md5Checksum: existingCache?.md5Checksum ?? "",
        modifiedTime: new Date().toISOString(),
        cachedAt: Date.now(),
        fileName: fullPath,
      });
      window.dispatchEvent(new CustomEvent("file-modified", { detail: { fileId: existing.id } }));
      if (existing.id === activeFileId) {
        window.dispatchEvent(new CustomEvent("files-pulled", { detail: { fileIds: [existing.id] } }));
      }
    }

    const remoteFiles = files.filter(file => !localFiles.has(file));
    if (remoteFiles.length && mount === activeProjectMountParam()) {
      const replaceMap = Object.fromEntries(replacements.map(d => [d.uploadName, d.existing.id]));
      const result = await upload(remoteFiles, rootFolderId, namePrefix, replaceMap);
      if (result.ok && mount === activeProjectMountParam()) {
        await recordUploads(remoteFiles.flatMap(file => {
          const uploaded = result.fileMap.get(getUploadFileName(file));
          return uploaded ? [{ file, uploaded }] : [];
        }), mount);
        if (mount === activeProjectMountParam()) await fetchAndCacheTree();
      }
    }

    // Expand folder
    if (targetFolderId && targetFolderId !== rootFolderId) {
      setExpandedFolders((prev) => new Set(prev).add(targetFolderId));
    }
  }, [activeFileId, expandZipFiles, fetchAndCacheTree, rootFolderId, setExpandedFolders, t, treeItems, upload]);

  const handleImportFilesClick = useCallback(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = "*/*";
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      await importFilesToFolder(files, selectedFolderId);
    };
    input.click();
  }, [importFilesToFolder, selectedFolderId]);

  const handleImportClick = useCallback((targetFolderId: string, mode: "files" | "folder") => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    if (mode === "folder") {
      input.setAttribute("webkitdirectory", "");
      input.setAttribute("directory", "");
    } else {
      input.accept = "*/*";
    }
    input.onchange = async () => {
      await importFilesToFolder(Array.from(input.files || []), targetFolderId);
    };
    input.click();
  }, [importFilesToFolder]);

  const handleImportGoogleWorkspaceClick = useCallback(async (targetFolderId: string) => {
    const input = prompt(t("contextMenu.importGoogleWorkspacePrompt"));
    if (!input) return;
    const sourceFileId = extractGoogleWorkspaceFileId(input);
    if (!sourceFileId) {
      alert(t("contextMenu.importGoogleWorkspaceInvalid"));
      return;
    }

    const namePrefix = folderPathFromId(targetFolderId) || undefined;
    try {
      const res = await fetch("/api/drive/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import-google-workspace",
          sourceFileId,
          namePrefix,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        alert(data.error || t("contextMenu.importFailed"));
        return;
      }
      if (data.meta) {
        await setCachedRemoteMeta({
          id: "current",
          rootFolderId,
          lastUpdatedAt: data.meta.lastUpdatedAt,
          files: data.meta.files,
          cachedAt: Date.now(),
        });
      }
      const file = data.file as { id: string; name: string; mimeType: string; modifiedTime?: string; md5Checksum?: string } | undefined;
      if (file) {
        const localMeta = await getLocalSyncMeta();
        if (localMeta) {
          localMeta.files[file.id] = {
            md5Checksum: file.md5Checksum ?? "",
            modifiedTime: file.modifiedTime ?? "",
            name: file.name,
          };
          localMeta.lastUpdatedAt = new Date().toISOString();
          await setLocalSyncMeta(localMeta);
        }
        await fetchAndCacheTree();
        onSelectFile(file.id, file.name.split("/").pop() || file.name, file.mimeType);
      } else {
        await fetchAndCacheTree();
      }
    } catch {
      alert(t("contextMenu.importFailed"));
    }
  }, [fetchAndCacheTree, onSelectFile, rootFolderId, t]);

  const importGoogleWorkspaceFile = useCallback(async (sourceFileId: string, targetFolderId: string) => {
    const namePrefix = folderPathFromId(targetFolderId) || undefined;
    const res = await fetch("/api/drive/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "import-google-workspace",
        sourceFileId,
        namePrefix,
      }),
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || t("contextMenu.importFailed"));
    }
    if (data.meta) {
      await setCachedRemoteMeta({
        id: "current",
        rootFolderId,
        lastUpdatedAt: data.meta.lastUpdatedAt,
        files: data.meta.files,
        cachedAt: Date.now(),
      });
    }
    const file = data.file as { id: string; name: string; mimeType: string; modifiedTime?: string; md5Checksum?: string } | undefined;
    if (file) {
      const localMeta = await getLocalSyncMeta();
      if (localMeta) {
        localMeta.files[file.id] = {
          md5Checksum: file.md5Checksum ?? "",
          modifiedTime: file.modifiedTime ?? "",
          name: file.name,
        };
        localMeta.lastUpdatedAt = new Date().toISOString();
        await setLocalSyncMeta(localMeta);
      }
      await fetchAndCacheTree();
      onSelectFile(file.id, file.name.split("/").pop() || file.name, file.mimeType);
    } else {
      await fetchAndCacheTree();
    }
  }, [fetchAndCacheTree, onSelectFile, rootFolderId, t]);

  const handleImportGoogleWorkspacePickerClick = useCallback(async (targetFolderId: string) => {
    try {
      const configRes = await fetch("/api/google/picker");
      const config = await configRes.json() as {
        accessToken?: string;
        appId?: string;
        developerKey?: string;
        error?: string;
      };
      if (!configRes.ok || config.error || !config.accessToken) {
        throw new Error(config.error || t("contextMenu.importFailed"));
      }
      if (!config.developerKey) {
        alert(t("contextMenu.importGooglePickerMissingKey"));
        return;
      }

      await loadGooglePickerApi();
      const pickerWindow = window as typeof window & {
        google?: {
          picker?: {
            Action: { PICKED: string; CANCEL: string };
            DocsView: new () => {
              setIncludeFolders: (value: boolean) => unknown;
              setSelectFolderEnabled: (value: boolean) => unknown;
              setMimeTypes: (value: string) => unknown;
            };
            PickerBuilder: new () => {
              setAppId: (value: string) => unknown;
              setOAuthToken: (value: string) => unknown;
              setDeveloperKey: (value: string) => unknown;
              addView: (view: unknown) => unknown;
              setCallback: (callback: (data: { action?: string; docs?: Array<{ id?: string }> }) => void) => unknown;
              build: () => { setVisible: (value: boolean) => void };
            };
          };
        };
      };
      const picker = pickerWindow.google?.picker;
      if (!picker) throw new Error("Google Picker did not initialize");

      const view = new picker.DocsView();
      view.setIncludeFolders(false);
      view.setSelectFolderEnabled(false);
      view.setMimeTypes("application/vnd.google-apps.document,application/vnd.google-apps.spreadsheet");

      const builder = new picker.PickerBuilder();
      if (config.appId) builder.setAppId(config.appId);
      builder.setOAuthToken(config.accessToken);
      builder.setDeveloperKey(config.developerKey);
      builder.addView(view);
      builder.setCallback((data) => {
        if (data.action !== picker.Action.PICKED) return;
        const sourceFileId = data.docs?.[0]?.id;
        if (!sourceFileId) return;
        importGoogleWorkspaceFile(sourceFileId, targetFolderId).catch((error) => {
          alert(error instanceof Error ? error.message : t("contextMenu.importFailed"));
        });
      });
      builder.build().setVisible(true);
    } catch (error) {
      alert(error instanceof Error ? error.message : t("contextMenu.importFailed"));
    }
  }, [importGoogleWorkspaceFile, t]);

  const buildDefaultName = useCallback(() => {
    const now = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `daily/${now.getFullYear()}/${p(now.getMonth() + 1)}/${p(now.getDate())}_${p(now.getHours())}_${p(now.getMinutes())}_${p(now.getSeconds())}`;
  }, []);

  const createFile = useCallback(async () => {
    const defaultName = buildDefaultName();
    const enteredName = createFileDialog.name.trim();
    const name = enteredName || defaultName;
    const ext = createFileDialog.ext === "custom"
      ? (createFileDialog.customExt.startsWith(".") ? createFileDialog.customExt : "." + createFileDialog.customExt)
      : createFileDialog.ext;
    const fileName = name + ext;
    const { addDateTime, addLocation } = createFileDialog;

    localStorage.setItem("createFileOptions", JSON.stringify({ addDateTime, addLocation }));
    const folderPath = createFileDialog.directory.trim().replace(/^\/+|\/+$/g, "");
    const fullName = folderPath ? `${folderPath}/${fileName}` : fileName;
    const projectMount = activeProjectMountParam();
    const existing = findFileByPath(treeItems, fullName);
    if (existing?.id.startsWith("new:") && !projectMount) {
      // A repeated create must never replace an unsynced draft.
      onSelectFile(existing.id, existing.name, existing.mimeType);
      return true;
    }
    if (existing && !confirm(t("contextMenu.fileAlreadyExists").replace("{name}", fileName))) return false;

    // Build initial YAML frontmatter from optional metadata (markdown only)
    const isMd = fileName.endsWith(".md");
    const frontmatterLines: string[] = [];
    if (isMd && addDateTime) {
      const now = new Date();
      const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
      frontmatterLines.push(`date: ${ts}`);
    }
    if (isMd && addLocation) {
      setCreateStage("location");
      const pos = await new Promise<GeolocationPosition | null>((resolve) => {
        const skip = () => resolve(null);
        skipLocation.current = skip;
        try {
          navigator.geolocation.getCurrentPosition(resolve, skip, { timeout: 10000 });
        } catch {
          skip();
        }
      });
      skipLocation.current = null;
      setCreateStage("saving");
      if (pos) {
        frontmatterLines.push("location:");
        frontmatterLines.push(`  latitude: ${pos.coords.latitude}`);
        frontmatterLines.push(`  longitude: ${pos.coords.longitude}`);
      }
    }
    const initialContent = frontmatterLines.length > 0
      ? `---\n${frontmatterLines.join("\n")}\n---\n\n`
      : "";

    if (projectMount !== activeProjectMountParam()) throw new Error("Workspace changed");
    if (existing) {
      // Project mounts are local-first. Updating the mount cache marks the
      // object dirty so Storage Sync can push it; sending a Drive request here
      // would target the user's personal Drive and leave this tree unchanged.
      if (projectMount) {
        await saveLocalEdit(existing.id, fullName, initialContent);
        await setCachedFile({
          fileId: existing.id,
          content: initialContent,
          md5Checksum: "",
          modifiedTime: new Date().toISOString(),
          cachedAt: Date.now(),
          fileName: fullName,
        });
        window.dispatchEvent(new CustomEvent("file-modified", { detail: { fileId: existing.id } }));
        onSelectFile(existing.id, existing.name, existing.mimeType);
        return true;
      }
      const res = await fetch("/api/drive/files?mount=drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update", fileId: existing.id, content: initialContent }),
      });
      if (!res.ok) throw new Error(`File update failed (${res.status})`);
      const data = await res.json();
      await setCachedFile({
        fileId: existing.id,
        content: initialContent,
        md5Checksum: data.md5Checksum ?? "",
        modifiedTime: data.file?.modifiedTime ?? "",
        cachedAt: Date.now(),
        fileName: fullName,
      });
      onSelectFile(existing.id, existing.name, existing.mimeType);
      return true;
    }

    // Drive uses a temporary ID until its background create finishes. On a
    // project mount the relative path is the permanent file identity.
    const tempId = projectMount ? fullName : `new:${fullName}`;
    const mimeType = fileName.endsWith(".yaml") || fileName.endsWith(".yml")
      ? "text/yaml"
      : "text/plain";

    const draft = {
      fileId: tempId, content: initialContent, md5Checksum: "", modifiedTime: "",
      cachedAt: Date.now(), fileName: fullName,
    };
    if (projectMount) {
      await setCachedFile(draft);
    } else if (!await addDriveDraft(draft, rootFolderId, mimeType)) {
      alert(t("fileTree.pathTaken").replace("{name}", fullName));
      return false;
    }

    // Add the new file to the tree optimistically
    // fullName may contain "/" (e.g. "2026/02/14_15_30_45.md") — split into
    // virtual folder path + base name, creating intermediate vfolder nodes
    const fullParts = fullName.split("/");
    const baseName = fullParts.pop()!;
    // folderParts = all path segments that should be virtual folders
    const folderParts = fullParts; // e.g. ["2026", "02"]

    const newNode: CachedTreeNode = {
      id: tempId,
      name: baseName,
      mimeType,
      isFolder: false,
      modifiedTime: new Date().toISOString(),
    };

    const sortNodes = (nodes: CachedTreeNode[]) =>
      nodes.sort((a, b) => {
        if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    setTreeItems((prev) => {
      // Ensure all intermediate virtual folders exist, then insert the file
      const ensureAndInsert = (
        nodes: CachedTreeNode[],
        remainingParts: string[],
        pathSoFar: string,
      ): CachedTreeNode[] => {
        if (remainingParts.length === 0) {
          if (nodes.some(node => node.id === tempId)) return nodes;
          return sortNodes([...nodes, newNode]);
        }
        const [nextPart, ...rest] = remainingParts;
        const nextPath = pathSoFar ? `${pathSoFar}/${nextPart}` : nextPart;
        const vfolderId = `vfolder:${nextPath}`;
        const existing = nodes.find((n) => n.id === vfolderId);
        if (existing) {
          // Folder exists — recurse into it
          return nodes.map((n) =>
            n.id === vfolderId
              ? { ...n, children: ensureAndInsert(n.children ?? [], rest, nextPath) }
              : n,
          );
        }
        // Create new virtual folder node with nested children
        // Build the chain of remaining folders
        let innerChildren: CachedTreeNode[] = [newNode];
        for (let i = rest.length - 1; i >= 0; i--) {
          const partPath = nextPath + "/" + rest.slice(0, i + 1).join("/");
          const innerFolderId = `vfolder:${partPath}`;
          innerChildren = [{
            id: innerFolderId,
            name: rest[i],
            mimeType: "application/vnd.google-apps.folder",
            isFolder: true,
            children: innerChildren,
          }];
        }
        const newFolder: CachedTreeNode = {
          id: vfolderId,
          name: nextPart,
          mimeType: "application/vnd.google-apps.folder",
          isFolder: true,
          children: rest.length === 0 ? [newNode] : innerChildren,
        };
        return sortNodes([...nodes, newFolder]);
      };
      return ensureAndInsert(prev, folderParts, "");
    });

    // Expand all intermediate virtual folders + parent
    {
      const foldersToExpand: string[] = [];
      let pathAcc = "";
      for (const part of folderParts) {
        pathAcc = pathAcc ? `${pathAcc}/${part}` : part;
        foldersToExpand.push(`vfolder:${pathAcc}`);
      }
      if (foldersToExpand.length > 0) {
        setExpandedFolders((prev) => {
          const next = new Set(prev);
          for (const f of foldersToExpand) next.add(f);
          return next;
        });
      }
    }

    // Open the file immediately
    onSelectFile(tempId, baseName, mimeType);

    // Only the shared migration worker creates Drive files. Push, reconnect
    // and the tree must all join the same upload for this draft.
    if (!projectMount) window.dispatchEvent(new Event("pending-files-created"));
    window.dispatchEvent(new CustomEvent("file-modified", { detail: { fileId: tempId } }));
    return true;
  }, [createFileDialog, onSelectFile, treeItems, t, buildDefaultName, setTreeItems, setExpandedFolders, rootFolderId]);

  const handleCreateFileSubmit = useCallback(async () => {
    if (!createFileDialog.open || creating.current) return;
    if (createFileDialog.ext === "custom" && !createFileDialog.customExt.trim()) return;
    creating.current = true;
    setCreateStage("saving");
    try {
      if (await createFile()) setCreateFileDialog(prev => ({ ...prev, open: false }));
    } catch (error) {
      console.warn("File creation failed", error);
      alert(t("fileTree.createFailed"));
    } finally {
      creating.current = false;
      setCreateStage(null);
    }
  }, [createFileDialog, createFile, t]);

  return {
    createFileDialog,
    openingFileDialog,
    createStage,
    skipLocation: () => skipLocation.current?.(),
    setCreateFileDialog,
    folderDialog,
    setFolderDialog,
    handleCreateFolder,
    handleCreateFolderSubmit,
    handleCreateFile,
    importFilesToFolder,
    handleImportFilesClick,
    handleImportClick,
    handleImportGoogleWorkspaceClick,
    handleImportGoogleWorkspacePickerClick,
    handleCreateFileSubmit,
    buildDefaultName,
  };
}
