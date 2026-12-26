import { protectedResourceMetadata, requireMcpHost } from "~/services/mcp-server/oauth.server";

export function loader({ request }: { request: Request }) {
  requireMcpHost(request);
  return Response.json(protectedResourceMetadata(), { headers: { "Access-Control-Allow-Origin": "*" } });
}
