// Connections the user allowed, one Drive file each. A connection works only
// while its file exists, so deleting the file revokes it. They are not kept in
// settings.json: that file is written back whole from a cache, which could
// bring a revoked connection back.

import crypto from "node:crypto";
import { refreshAccessToken } from "~/services/google-auth.server";
import { createFile, deleteFile, DriveApiError, ensureSubFolder, getFileMetadata, listFiles, readFile } from "~/services/google-drive.server";
import type { McpGrant } from "./oauth.server";

const FOLDER = "mcp-connections";
const CHECK_TTL_MS = 60_000;

export interface McpConnection {
  id: string;
  clientName: string;
  /** Where the app received its access. Unlike the name, the app cannot make this up. */
  host: string;
  folder: string;
  write: boolean;
  createdAt: string;
}

/** The connection was revoked, here or in the Google account. */
export class ConnectionEnded extends Error {}

const isGone = (error: unknown) => error instanceof DriveApiError && error.status === 404;

export async function addConnection(accessToken: string, rootFolderId: string, details: Omit<McpConnection, "id" | "createdAt">): Promise<string> {
  const folderId = await ensureSubFolder(accessToken, rootFolderId, FOLDER);
  const createdAt = new Date().toISOString();
  const file = await createFile(accessToken, `${createdAt}.json`, JSON.stringify({ ...details, createdAt }, null, 2), folderId, "application/json");
  return file.id;
}

export async function listConnections(accessToken: string, rootFolderId: string): Promise<McpConnection[]> {
  const files = await listFiles(accessToken, await ensureSubFolder(accessToken, rootFolderId, FOLDER));
  const connections = await Promise.all(files.map(async ({ id, createdTime }) => {
    const unknown = { id, clientName: "?", host: "?", folder: "?", write: true, createdAt: createdTime ?? "" };
    try {
      // A damaged file still allows access, so it is listed and can be removed.
      const { clientName, host, folder, write, createdAt } = JSON.parse(await readFile(accessToken, id));
      return { id, clientName: String(clientName), host: String(host), folder: String(folder), write: write === true, createdAt: String(createdAt) };
    } catch (error) {
      return isGone(error) ? null : unknown;
    }
  }));
  return connections.filter((connection) => connection !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function removeConnection(accessToken: string, rootFolderId: string, id: string): Promise<void> {
  const folderId = await ensureSubFolder(accessToken, rootFolderId, FOLDER);
  try {
    const file = await getFileMetadata(accessToken, id);
    if (!file.parents?.includes(folderId)) throw new Response("Not an MCP connection", { status: 404 });
    await deleteFile(accessToken, id);
  } catch (error) {
    if (!isGone(error)) throw error;
  }
  checked.delete(id);
}

// --- Access for a request ---

const checked = new Map<string, number>();
const googleTokens = new Map<string, { accessToken: string; until: number }>();

function remember<T>(cache: Map<string, T>, key: string, value: T) {
  cache.delete(key);
  if (cache.size >= 1_000) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

async function googleAccess(refreshToken: string): Promise<string> {
  const key = crypto.createHash("sha256").update(refreshToken).digest("hex");
  const known = googleTokens.get(key);
  if (known && known.until > Date.now()) return known.accessToken;
  try {
    const { accessToken, expiryTime } = await refreshAccessToken(refreshToken, AbortSignal.timeout(10_000));
    remember(googleTokens, key, { accessToken, until: expiryTime - 5 * 60_000 });
    return accessToken;
  } catch (error) {
    googleTokens.delete(key);
    const reason = (error as { response?: { data?: { error?: string } } }).response?.data?.error;
    if (reason === "invalid_grant") throw new ConnectionEnded();
    // SDK errors can hold the request with its secrets, so none is passed on.
    throw new Error("Google sign-in is not available right now");
  }
}

/** A Google access token, if the connection still stands. Another instance may lag by a minute. */
export async function openConnection(grant: McpGrant): Promise<string> {
  const accessToken = await googleAccess(grant.googleRefreshToken);
  if ((checked.get(grant.connectionId) ?? 0) > Date.now()) return accessToken;
  try {
    if ((await getFileMetadata(accessToken, grant.connectionId)).trashed) throw new ConnectionEnded();
  } catch (error) {
    if (isGone(error)) throw new ConnectionEnded();
    throw error;
  }
  remember(checked, grant.connectionId, Date.now() + CHECK_TTL_MS);
  return accessToken;
}
