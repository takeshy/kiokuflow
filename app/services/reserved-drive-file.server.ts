import { randomUUID } from "node:crypto";
import { getFileMetadata, type DriveFile } from "./google-drive.server";

const API = "https://www.googleapis.com/drive/v3";
const FIELDS = "id,name,mimeType,parents,trashed,md5Checksum,modifiedTime,createdTime,size";

async function driveFetch(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), Authorization: `Bearer ${token}` },
    signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) });
}

export async function generateDriveFileId(token: string, signal: AbortSignal): Promise<string> {
  const response = await driveFetch(token, `${API}/files/generateIds?count=1&space=drive&type=files`, { signal });
  if (!response.ok) throw new Error(`Cannot reserve Drive file ID (${response.status})`);
  const { ids } = await response.json() as { ids?: string[] };
  if (!ids?.[0]) throw new Error("Drive did not return a file ID");
  return ids[0];
}

/** All attempts for a draft use its reserved ID, including after a lost response. */
export async function createReservedDriveFile(
  token: string, root: string, name: string, id: string, signal: AbortSignal,
  options: { mimeType: string; content: string; timeline?: boolean },
): Promise<{ file: DriveFile; reused: boolean }> {
  const boundary = `kiokuflow-${randomUUID()}`;
  const metadata = {
    id, name, parents: [root], mimeType: options.mimeType,
    ...(options.timeline ? { appProperties: { kiokuflowSource: "timeline" } } : {}),
  };
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n${options.content}\r\n--${boundary}--\r\n`;
  const response = await driveFetch(token, `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${FIELDS}`, {
    method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body, signal,
  });
  const reused = response.status === 409;
  if (!response.ok && !reused) throw new Error(`Cannot create Drive file (${response.status})`);
  const file: DriveFile = reused ? await getFileMetadata(token, id, { signal }) : await response.json();
  if (file.id !== id || file.trashed || !file.parents?.includes(root)) {
    throw new Error("Reserved Drive file no longer belongs to this workspace");
  }
  return { file, reused };
}
