import { oauthErrorResponse, OAuthError, readBody, registerClient, requireMcpHost } from "~/services/mcp-server/oauth.server";

export async function action({ request }: { request: Request }) {
  requireMcpHost(request);
  try {
    let body: unknown;
    try { body = JSON.parse(await readBody(request, 32 * 1024)); } catch (error) {
      throw error instanceof OAuthError ? error : new OAuthError("invalid_client_metadata", "Send JSON client metadata");
    }
    return Response.json(registerClient(body), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return oauthErrorResponse(error);
  }
}
