import { authorizationServerMetadata, requireMcpHost } from "~/services/mcp-server/oauth.server";

export function loader({ request }: { request: Request }) {
  requireMcpHost(request);
  return Response.json(authorizationServerMetadata(), { headers: { "Access-Control-Allow-Origin": "*" } });
}
