import { DRIVE_UPLOAD_LIMIT_BYTES, isValidDriveUploadSize } from "~/constants/upload";
import type { Route } from "./+types/api.drive.upload-resumable";
import { requireAuth } from "~/services/session.server";
import { getValidTokens } from "~/services/google-auth.server";
import {
  createResumableUploadSession,
  getFileMetadata,
  updateResumableUploadSession,
} from "~/services/google-drive.server";
import { upsertFileInMeta, upsertFilesInMeta } from "~/services/sync-meta.server";
import { parallelProcess } from "~/utils/parallel";

function sanitizeDrivePath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/\.\.\//g, "")
    .replace(/^\/+/, "")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

function guessUploadMimeType(fileName: string, requestedMimeType: string | null | undefined): string {
  if (requestedMimeType && requestedMimeType !== "application/octet-stream") return requestedMimeType;
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".base")) return "text/yaml";
  if (lower.endsWith(".kanban")) return "text/yaml";
  if (lower.endsWith(".dashboard")) return "text/yaml";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "text/yaml";
  return requestedMimeType || "application/octet-stream";
}

export async function action({ request }: Route.ActionArgs) {
  const tokens = await requireAuth(request);
  const { tokens: validTokens, setCookieHeader } = await getValidTokens(request, tokens);
  const responseHeaders = setCookieHeader ? { "Set-Cookie": setCookieHeader } : undefined;

  const body = await request.json().catch(() => null) as
    | {
        intent?: "create-session" | "complete" | "complete-batch";
        folderId?: string;
        namePrefix?: string;
        clientPath?: string;
        fileName?: string;
        mimeType?: string;
        size?: number;
        replaceFileId?: string;
        fileId?: string;
        fileIds?: string[];
      }
    | null;

  if (!body?.intent) {
    return Response.json({ error: "Invalid request" }, { status: 400, headers: responseHeaders });
  }

  const targetFolderId = body.folderId || validTokens.rootFolderId;

  if (body.intent === "complete-batch") {
    const submittedFileIds = Array.isArray(body.fileIds) ? body.fileIds : [];
    const fileIds = Array.from(new Set(submittedFileIds.filter((id): id is string =>
      typeof id === "string" && id.length > 0
    )));
    if (fileIds.length === 0 || fileIds.length > 1000) {
      return Response.json({ error: "Missing or invalid fileIds" }, { status: 400, headers: responseHeaders });
    }

    const files = await parallelProcess(
      fileIds,
      (fileId) => getFileMetadata(validTokens.accessToken, fileId),
      5,
    );
    if (files.some((file) => !file.parents?.includes(targetFolderId))) {
      return Response.json(
        { error: "An uploaded file does not belong to target folder" },
        { status: 400, headers: responseHeaders }
      );
    }

    await upsertFilesInMeta(validTokens.accessToken, targetFolderId, files);
    return Response.json({ files }, { headers: responseHeaders });
  }

  if (body.intent === "create-session") {
    const clientPath = body.clientPath || body.fileName || "";
    const safeName = sanitizeDrivePath(clientPath);
    if (!safeName) {
      return Response.json({ error: "Invalid file path" }, { status: 400, headers: responseHeaders });
    }

    const size = Number(body.size);
    if (!isValidDriveUploadSize(size)) {
      return Response.json(
        { error: `Invalid file size. Max ${DRIVE_UPLOAD_LIMIT_BYTES / 1024 ** 3} GB per file.` },
        { status: 413, headers: responseHeaders }
      );
    }

    const safePrefix = sanitizeDrivePath(body.namePrefix || "");
    const uploadName = safePrefix ? `${safePrefix}/${safeName}` : safeName;
    const mimeType = guessUploadMimeType(uploadName, body.mimeType);
    const uploadOptions = { origin: request.headers.get("Origin") || new URL(request.url).origin };
    let uploadUrl: string;

    if (body.replaceFileId) {
      const fileMeta = await getFileMetadata(validTokens.accessToken, body.replaceFileId);
      if (!fileMeta.parents?.includes(targetFolderId)) {
        return Response.json(
          { error: "File does not belong to target folder" },
          { status: 400, headers: responseHeaders }
        );
      }
      uploadUrl = await updateResumableUploadSession(
        validTokens.accessToken,
        body.replaceFileId,
        mimeType,
        size,
        uploadOptions
      );
    } else {
      uploadUrl = await createResumableUploadSession(
        validTokens.accessToken,
        uploadName,
        targetFolderId,
        mimeType,
        size,
        uploadOptions
      );
    }

    return Response.json({ uploadUrl, name: safeName }, { headers: responseHeaders });
  }

  const fileId = body.fileId;
  if (!fileId) {
    return Response.json({ error: "Missing fileId" }, { status: 400, headers: responseHeaders });
  }

  const file = await getFileMetadata(validTokens.accessToken, fileId);
  if (!file.parents?.includes(targetFolderId)) {
    return Response.json(
      { error: "Uploaded file does not belong to target folder" },
      { status: 400, headers: responseHeaders }
    );
  }

  await upsertFileInMeta(validTokens.accessToken, targetFolderId, file);
  return Response.json({ file }, { headers: responseHeaders });
}
