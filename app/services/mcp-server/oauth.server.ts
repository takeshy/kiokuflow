// OAuth 2.1 authorization server for the kiokuflow MCP server.
//
// This server stores nothing: client registrations, authorization codes and tokens are
// sealed with a key derived from SESSION_SECRET. What can be revoked is the
// connection they name, see connections.server.ts.

import crypto from "node:crypto";
import { ConnectionEnded, openConnection } from "./connections.server";
import { deriveSessionKey, googleOAuthClientFingerprint } from "~/services/session.server";

export const MCP_SCOPES = ["files:read", "files:write"] as const;

const CODE_TTL_MS = 60_000;
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_TTL_MS = 60 * 24 * 60 * 60_000;
const MAX_REDIRECT_URIS = 10;

/** What the user agreed to on the consent screen. */
export interface McpGrant {
  connectionId: string;
  clientId: string;
  clientName: string;
  googleRefreshToken: string;
  googleClient: string;
  rootFolderId: string;
  /** The only folder the client may see, without a trailing slash. */
  folder: string;
  write: boolean;
}

interface Client { redirectUris: string[]; name: string }
interface Code extends McpGrant { jti: string; redirectUri: string; challenge: string }
type Kind = "client" | "code" | "access" | "refresh";

export class OAuthError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}

/** The one public origin of this server. Never taken from the Host header. */
export function mcpOrigin(): string {
  const callback = process.env.GOOGLE_REDIRECT_URI;
  if (!callback) throw new Error("GOOGLE_REDIRECT_URI must be set to use the MCP server");
  return new URL(callback).origin;
}

export const mcpResource = () => `${mcpOrigin()}/mcp`;

/** Custom domains of published sites reach the same routes. Only the app itself serves MCP. */
export function requireMcpHost(request: Request): void {
  const host = request.headers.get("host") || new URL(request.url).host;
  if (host.toLowerCase() !== new URL(mcpOrigin()).host) throw new Response("Not found", { status: 404 });
}

// --- Sealed values ---

function seal(kind: Kind, value: unknown, ttlMs?: number): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveSessionKey(`mcp-server:${kind}`), iv);
  const body = JSON.stringify({ v: value, ...(ttlMs ? { exp: Date.now() + ttlMs } : {}) });
  const sealed = Buffer.concat([cipher.update(body, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

function open<T>(kind: Kind, token: unknown): T | null {
  if (typeof token !== "string" || token.length > 16_384) return null;
  try {
    const bytes = Buffer.from(token, "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", deriveSessionKey(`mcp-server:${kind}`), bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(12, 28));
    const { v, exp } = JSON.parse(decipher.update(bytes.subarray(28), undefined, "utf8") + decipher.final("utf8"));
    return exp === undefined || exp > Date.now() ? v as T : null;
  } catch {
    return null;
  }
}

// --- Clients ---

const isLoopback = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

function parseRedirectUri(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > 2_000 || value.includes("#") || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password) return null;
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url)) ? url : null;
}

/** Dynamic client registration (RFC 7591). The client ID carries the registration itself. */
export function registerClient(body: unknown) {
  const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const uris = input.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECT_URIS || !uris.every(parseRedirectUri)) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be HTTPS or loopback addresses");
  }
  // eslint-disable-next-line no-control-regex
  const name = (typeof input.client_name === "string" ? input.client_name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 80) : "") || "MCP client";
  const client: Client = { redirectUris: uris as string[], name };
  const clientId = seal("client", client);
  if (clientId.length > 6_000) throw new OAuthError("invalid_client_metadata", "The registration is too large");
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** Exact match, except that a loopback address may use any port (RFC 8252). */
function allowsRedirect(client: Client, value: string): boolean {
  const url = parseRedirectUri(value);
  if (!url) return false;
  return client.redirectUris.some((registered) => {
    if (registered === value) return true;
    const known = new URL(registered);
    return known.protocol === "http:" && url.protocol === "http:" && isLoopback(known)
      && known.hostname === url.hostname && known.pathname === url.pathname && known.search === url.search;
  });
}

// --- Authorization request ---

export interface AuthorizationRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  challenge: string;
  wantsWrite: boolean;
}

/** Errors before the redirect address is verified are shown, never redirected. */
export function readAuthorizationRequest(params: URLSearchParams): AuthorizationRequest {
  const clientId = params.get("client_id") || "";
  const client = open<Client>("client", clientId);
  if (!client) throw new OAuthError("invalid_client", "This app is not registered. Start the connection again from the app.");
  const redirectUri = params.get("redirect_uri") || "";
  if (!allowsRedirect(client, redirectUri)) throw new OAuthError("invalid_redirect_uri", "The return address does not match the app's registration.");
  if (params.get("response_type") !== "code") throw new OAuthError("unsupported_response_type", "Only the authorization code flow is supported.");
  const challenge = params.get("code_challenge") || "";
  if (params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    throw new OAuthError("invalid_request", "PKCE with S256 is required.");
  }
  checkResource(params.get("resource"));
  const scope = params.get("scope");
  return {
    clientId, clientName: client.name, redirectUri, challenge, state: params.get("state"),
    wantsWrite: !scope || scope.split(" ").includes("files:write"),
  };
}

function checkResource(value: string | null) {
  if (value === null) return;
  if (!URL.canParse(value) || new URL(value).href.replace(/\/$/, "") !== mcpResource()) {
    throw new OAuthError("invalid_target", "The requested resource is not this MCP server.");
  }
}

export function redirectBack(request: AuthorizationRequest, result: Record<string, string>): string {
  const url = new URL(request.redirectUri);
  for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value);
  if (request.state !== null) url.searchParams.set("state", request.state);
  url.searchParams.set("iss", mcpOrigin());
  return url.href;
}

export function issueCode(request: AuthorizationRequest, grant: Omit<McpGrant, "clientId" | "clientName" | "googleClient">): string {
  const code: Code = {
    ...grant, clientId: request.clientId, clientName: request.clientName, googleClient: googleOAuthClientFingerprint(),
    jti: crypto.randomUUID(), redirectUri: request.redirectUri, challenge: request.challenge,
  };
  return seal("code", code, CODE_TTL_MS);
}

// --- Tokens ---

// Codes live for a minute, so remembering used ones in memory is enough on one
// instance. PKCE still protects a replay that reaches another instance.
const usedCodes = new Map<string, number>();

function redeemOnce(jti: string): boolean {
  const now = Date.now();
  for (const [id, until] of usedCodes) if (until <= now) usedCodes.delete(id);
  if (usedCodes.has(jti)) return false;
  usedCodes.set(jti, now + CODE_TTL_MS);
  return true;
}

export async function exchangeToken(form: URLSearchParams) {
  checkResource(form.get("resource"));
  const type = form.get("grant_type");
  if (type === "authorization_code") {
    const code = open<Code>("code", form.get("code"));
    const verifier = form.get("code_verifier") || "";
    const proof = crypto.createHash("sha256").update(verifier).digest("base64url");
    if (!code || code.clientId !== form.get("client_id") || code.redirectUri !== form.get("redirect_uri")
      || code.challenge !== proof || !redeemOnce(code.jti)) {
      throw new OAuthError("invalid_grant", "The authorization code is invalid, expired or already used");
    }
    return issueTokens(code);
  }
  if (type === "refresh_token") {
    const grant = open<McpGrant>("refresh", form.get("refresh_token"));
    if (!grant || (form.has("client_id") && grant.clientId !== form.get("client_id")) || !isCurrent(grant)) {
      throw new OAuthError("invalid_grant", "The refresh token is invalid or expired");
    }
    const scope = form.get("scope")?.split(" ");
    if (scope?.includes("files:write") && !grant.write) throw new OAuthError("invalid_scope", "Write access was not granted");
    await openConnection(grant).catch((error: unknown) => {
      if (error instanceof ConnectionEnded) throw new OAuthError("invalid_grant", "The connection was removed");
      throw new OAuthError("temporarily_unavailable", "Google did not answer. Try again in a moment", 503);
    });
    return issueTokens(grant);
  }
  throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}

function issueTokens({ connectionId, clientId, clientName, googleRefreshToken, googleClient, rootFolderId, folder, write }: McpGrant) {
  const grant: McpGrant = { connectionId, clientId, clientName, googleRefreshToken, googleClient, rootFolderId, folder, write };
  return {
    access_token: seal("access", { ...grant, clientId: "" }, ACCESS_TTL_MS),
    token_type: "Bearer",
    expires_in: ACCESS_TTL_MS / 1000,
    refresh_token: seal("refresh", grant, REFRESH_TTL_MS),
    scope: write ? "files:read files:write" : "files:read",
  };
}

/** Tokens stop working when the server switches to another Google OAuth client. */
const isCurrent = (grant: McpGrant) => grant.googleClient === googleOAuthClientFingerprint();

export function readAccessToken(request: Request): McpGrant | null {
  const token = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.get("authorization") || "")?.[1];
  const grant = open<McpGrant>("access", token);
  return grant && isCurrent(grant) ? grant : null;
}

// --- Metadata ---

export const protectedResourceMetadata = () => ({
  resource: mcpResource(),
  authorization_servers: [mcpOrigin()],
  scopes_supported: MCP_SCOPES,
  bearer_methods_supported: ["header"],
  resource_name: "kiokuflow",
});

export function authorizationServerMetadata() {
  const origin = mcpOrigin();
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/auth/mcp/authorize`,
    token_endpoint: `${origin}/auth/mcp/token`,
    registration_endpoint: `${origin}/auth/mcp/register`,
    scopes_supported: MCP_SCOPES,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  };
}

/** Reads a small request body, and stops as soon as it is too large. */
export async function readBody(request: Request, maxBytes: number): Promise<string> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  for (let size = 0; reader;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new OAuthError("invalid_request", "The request body is too large", 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function oauthErrorResponse(error: unknown): Response {
  if (!(error instanceof OAuthError)) throw error;
  return Response.json({ error: error.code, error_description: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
}
