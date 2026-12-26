import type { Route } from "./+types/api.mcp.connections";
import { getValidTokens } from "~/services/google-auth.server";
import { listConnections, removeConnection } from "~/services/mcp-server/connections.server";
import { requireAuth } from "~/services/session.server";

async function open(request: Request) {
  const { tokens, setCookieHeader } = await getValidTokens(request, await requireAuth(request));
  return { tokens, headers: { "Cache-Control": "no-store", ...(setCookieHeader ? { "Set-Cookie": setCookieHeader } : {}) } };
}

export async function loader({ request }: Route.LoaderArgs) {
  const { tokens, headers } = await open(request);
  return Response.json({ connections: await listConnections(tokens.accessToken, tokens.rootFolderId) }, { headers });
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "DELETE") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const { tokens, headers } = await open(request);
  const { id } = await request.json() as { id?: unknown };
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) return Response.json({ error: "Invalid id" }, { status: 400, headers });
  await removeConnection(tokens.accessToken, tokens.rootFolderId, id);
  return Response.json({ ok: true }, { headers });
}
