import type { Route } from "./+types/api.obsidian.token";
import { isLocalRuntime } from "~/services/app-runtime.server";
import { refreshAccessToken } from "~/services/google-auth.server";
import { checkSyncRefreshLimit, getSyncClientIp } from "~/services/sync-refresh-limit.server";

const MAX_BODY_BYTES = 8 * 1024;
const GOOGLE_REFRESH_TIMEOUT_MS = 5_000;

// Token refresh for external sync clients (Obsidian / Desktop plugins). The
// OAuth client secret stays server-side; file contents never pass through here.
export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const clientIp = getSyncClientIp(
    request.headers.get("x-forwarded-for"),
    typeof context.clientAddress === "string" ? context.clientAddress : undefined,
    !isLocalRuntime(),
    Boolean(process.env.K_SERVICE),
  );
  const retryAfter = checkSyncRefreshLimit(clientIp);
  if (retryAfter !== undefined) {
    return rejectUnreadBody(429, "Too many token refresh requests", { "Retry-After": String(retryAfter) });
  }

  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return rejectUnreadBody(413, "Request body is too large");
  }
  const reader = request.body?.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let size = 0;
  let body: { refreshToken?: unknown } | null;
  try {
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.byteLength > MAX_BODY_BYTES) return rejectUnreadBody(413, "Request body is too large");
      bytes.set(value, size);
      size += value.byteLength;
    }
    body = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  } finally {
    reader?.releaseLock();
  }

  const refreshToken = body?.refreshToken;
  if (typeof refreshToken !== "string" || !refreshToken) {
    return Response.json({ error: "refreshToken is required" }, { status: 400 });
  }

  const timeout = AbortSignal.timeout(GOOGLE_REFRESH_TIMEOUT_MS);
  try {
    const { accessToken, expiryTime } = await refreshAccessToken(
      refreshToken, AbortSignal.any([timeout, request.signal]),
    );
    return Response.json({
      access_token: accessToken,
      expires_in: Math.floor((expiryTime - Date.now()) / 1000),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    if (timeout.aborted) {
      return Response.json({ error: "Google token refresh timed out" }, { status: 504 });
    }
    return Response.json({ error: "Token refresh failed" }, { status: 401 });
  }
}

function rejectUnreadBody(status: 413 | 429, error: string, headers?: Record<string, string>) {
  // Let Node flush the response, then close the HTTP/1 connection even if
  // the sender never finishes the body.
  return Response.json({ error }, { status, headers: { ...headers, Connection: "close" } });
}
