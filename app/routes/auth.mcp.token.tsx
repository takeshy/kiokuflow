import { exchangeToken, oauthErrorResponse, readBody, requireMcpHost } from "~/services/mcp-server/oauth.server";

export async function action({ request }: { request: Request }) {
  requireMcpHost(request);
  try {
    const form = new URLSearchParams(await readBody(request, 64 * 1024));
    return Response.json(await exchangeToken(form), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return oauthErrorResponse(error);
  }
}
