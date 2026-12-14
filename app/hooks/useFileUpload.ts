import { useState, useCallback } from "react";
import { activeProjectMountParam } from "~/services/indexeddb-cache";
import { ragRegisterNewFile } from "~/services/rag-sync";
import { parallelProcess } from "~/utils/parallel";
import { DRIVE_UPLOAD_LIMIT_BYTES, isValidDriveUploadSize } from "~/constants/upload";
import { RAG_FILE_LIMIT_BYTES } from "~/constants/rag";

const UPLOAD_CONCURRENCY = 3;

export interface UploadProgress {
  name: string;
  status: "uploading" | "done" | "error";
  error?: string;
}

export interface UploadedFile {
  id: string;
  name: string;
  md5Checksum?: string;
  modifiedTime?: string;
  mimeType?: string;
  size?: string;
}

export interface UploadReturn {
  ok: boolean;
  failedNames: Set<string>;
  /** Map from client upload path to uploaded Drive file metadata */
  fileMap: Map<string, UploadedFile>;
}

export type UploadFile = File & {
  relativePathForUpload?: string;
};

export function getUploadFileName(file: File): string {
  const uploadFile = file as UploadFile;
  return uploadFile.relativePathForUpload || uploadFile.webkitRelativePath || file.name;
}

export async function uploadFileDirectToDrive(
  file: File,
  options: {
    folderId: string;
    clientName: string;
    namePrefix?: string;
    replaceFileId?: string;
  },
): Promise<UploadedFile> {
  // Only the small session-creation request goes through Cloud Run. Sending
  // the file itself straight to Drive avoids proxy request-size limits and
  // keeps large uploads from occupying a Cloud Run instance twice (receive +
  // forward).
  const sessionResponse = await fetch("/api/drive/upload-resumable", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      intent: "create-session",
      folderId: options.folderId,
      clientPath: options.clientName,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      namePrefix: options.namePrefix,
      replaceFileId: options.replaceFileId,
    }),
  });
  const session = await sessionResponse.json().catch(() => ({})) as {
    uploadUrl?: string;
    error?: string;
  };
  if (!sessionResponse.ok || !session.uploadUrl) {
    throw new Error(session.error || "Could not start upload");
  }

  const uploadResponse = await fetch(session.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  const uploaded = await uploadResponse.json().catch(() => ({})) as UploadedFile & { error?: { message?: string } };
  if (!uploadResponse.ok || !uploaded.id) {
    throw new Error(uploaded.error?.message || `Upload failed (${uploadResponse.status})`);
  }
  return uploaded;
}

async function finalizeUploadMetadata(folderId: string, files: UploadedFile[]): Promise<Set<string>> {
  const failedIds = new Set<string>();
  if (files.length === 0) return failedIds;

  try {
    const response = await fetch("/api/drive/upload-resumable", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        intent: "complete-batch",
        folderId,
        fileIds: files.map((file) => file.id),
      }),
    });
    if (response.ok) return failedIds;
  } catch {
    // Fall back to serialized completion below. The content is already on Drive,
    // so retrying metadata registration must not upload the file a second time.
  }

  for (const file of files) {
    try {
      const response = await fetch("/api/drive/upload-resumable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "complete", folderId, fileId: file.id }),
      });
      if (!response.ok) failedIds.add(file.id);
    } catch {
      failedIds.add(file.id);
    }
  }
  return failedIds;
}

export function useFileUpload(projectSizeLimit: number | null = 20 * 1024 ** 2) {
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<UploadProgress[]>([]);

  const upload = useCallback(
    async (files: File[], folderId: string, namePrefix?: string, replaceMap?: Record<string, string>): Promise<UploadReturn> => {
      const fail: UploadReturn = { ok: false, failedNames: new Set(), fileMap: new Map() };
      if (files.length === 0) return fail;

      setUploading(true);

      const mountParam = activeProjectMountParam();
      const sizeLimitBytes = mountParam ? projectSizeLimit : DRIVE_UPLOAD_LIMIT_BYTES;
      const allowed = (file: File) => mountParam
        ? sizeLimitBytes === null || file.size <= sizeLimitBytes
        : isValidDriveUploadSize(file.size);
      // Initialize progress with client-side size checks
      const initial: UploadProgress[] = files.map((f) => {
        const name = getUploadFileName(f);
        if (sizeLimitBytes !== null && !allowed(f)) {
          const limitMB = Math.round(sizeLimitBytes / 1024 / 1024);
          return {
            name,
            status: "error" as const,
            error: `Too large (${(f.size / 1024 / 1024).toFixed(1)}MB). Max ${limitMB}MB.`,
          };
        }
        return { name, status: "uploading" as const };
      });
      setProgress(initial);

      const validFiles = files.filter(allowed);
      const failedNames = new Set(files.filter(file => !allowed(file)).map(getUploadFileName));
      if (validFiles.length === 0) {
        setUploading(false);
        return { ...fail, failedNames };
      }
      const fileMap = new Map<string, UploadedFile>();

      // Project mount: upload through the storage API in one batch. fileId is
      // the mount-relative path; Drive resumable sessions / sync-meta
      // registration / File Search RAG don't apply here.
      if (mountParam) {
        try {
          const formData = new FormData();
          formData.set("mount", mountParam);
          for (const f of validFiles) {
            const clientName = getUploadFileName(f);
            formData.append("files", f);
            formData.append("filePaths", namePrefix ? `${namePrefix}/${clientName}` : clientName);
          }
          const res = await fetch("/api/storage/upload", { method: "POST", body: formData });
          const dataJson = (await res.json().catch(() => ({}))) as {
            results?: Array<{ name: string; object?: { relativePath: string; contentType: string; md5Hash: string; updatedAt: number }; error?: string }>;
            error?: string;
          };
          if (!res.ok || !dataJson.results) {
            const error = dataJson.error || "Upload failed";
            for (const f of validFiles) {
              const clientName = getUploadFileName(f);
              failedNames.add(clientName);
              failedNames.add(f.name);
              setProgress((prev) => prev.map((p) => (p.name === clientName ? { ...p, status: "error", error } : p)));
            }
            setUploading(false);
            return { ok: false, failedNames, fileMap };
          }
          for (const [index, f] of validFiles.entries()) {
            const clientName = getUploadFileName(f);
            const result = dataJson.results[index];
            if (!result?.object) {
              const error = result?.error || "Upload failed";
              failedNames.add(clientName);
              failedNames.add(f.name);
              setProgress((prev) => prev.map((p) => (p.name === clientName ? { ...p, status: "error", error } : p)));
              continue;
            }
            const uploaded: UploadedFile = {
              id: result.object.relativePath,
              name: result.object.relativePath,
              md5Checksum: result.object.md5Hash,
              modifiedTime: result.object.updatedAt ? new Date(result.object.updatedAt).toISOString() : undefined,
              mimeType: result.object.contentType,
            };
            fileMap.set(clientName, uploaded);
            setProgress((prev) => prev.map((p) => (p.name === clientName ? { ...p, status: "done" } : p)));
          }
          setUploading(false);
          return { ok: true, failedNames, fileMap };
        } catch {
          for (const f of validFiles) {
            const clientName = getUploadFileName(f);
            failedNames.add(clientName);
            failedNames.add(f.name);
            setProgress((prev) => prev.map((p) => (p.name === clientName ? { ...p, status: "error", error: "Network error" } : p)));
          }
          setUploading(false);
          return { ok: false, failedNames, fileMap };
        }
      }

      const results = await parallelProcess(validFiles, async (f) => {
        const clientName = getUploadFileName(f);
        try {
          const replaceFileId = replaceMap && Object.hasOwn(replaceMap, clientName) ? replaceMap[clientName] : undefined;
          const completed = await uploadFileDirectToDrive(f, {
            folderId,
            clientName,
            namePrefix,
            replaceFileId,
          });
          return { file: f, clientName, completed };
        } catch (cause) {
          const error = cause instanceof Error ? cause.message : "Network error";
          failedNames.add(clientName);
          failedNames.add(f.name);
          setProgress((prev) =>
            prev.map((p) =>
              p.name === clientName ? { ...p, status: "error", error } : p
            )
          );
          return { file: f, clientName, error };
        }
      }, UPLOAD_CONCURRENCY);

      const completedFiles = results.flatMap((result) => result.completed ? [result.completed] : []);
      const metadataFailures = await finalizeUploadMetadata(folderId, completedFiles);

      for (const result of results) {
        const { file, clientName, completed } = result;
        if (!completed) continue;
        if (metadataFailures.has(completed.id)) {
          const error = "Uploaded, but sync registration failed";
          failedNames.add(clientName);
          failedNames.add(file.name);
          setProgress((prev) =>
            prev.map((p) => (p.name === clientName ? { ...p, status: "error", error } : p))
          );
          continue;
        }

        // Replacements still need a metadata check to retire stale RAG entries.
        if (file.size <= RAG_FILE_LIMIT_BYTES || (replaceMap && Object.hasOwn(replaceMap, clientName))) {
          ragRegisterNewFile(completed.id, completed.name);
        }
        fileMap.set(clientName, completed);
        setProgress((prev) =>
          prev.map((p) => (p.name === clientName ? { ...p, status: "done" } : p))
        );
      }

      setUploading(false);
      return { ok: true, failedNames, fileMap };
    },
    [projectSizeLimit]
  );

  const clearProgress = useCallback(() => {
    setProgress([]);
  }, []);

  return { uploading, progress, upload, clearProgress };
}
