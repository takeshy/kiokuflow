import { z } from "zod";
import type { Route } from "./+types/api.web-search";
import { requireAuth } from "~/services/session.server";
import { validateOrigin } from "~/utils/security";

const schema = z.object({
  provider: z.enum(["tavily", "brave"]),
  query: z.string().trim().min(1).max(1000),
});
const headers = { "Cache-Control": "no-store" };

// Only availability flags reach the client. The server chooses the fixed search endpoint.
export async function loader({ request }: Route.LoaderArgs) {
  const session = await requireAuth(request);
  if (session.currentProjectId || !session.rootFolderId) return new Response(null, { status: 403 });
  return Response.json({
    gemini: !!session.geminiApiKey, openai: !!session.openaiApiKey,
    tavily: !!session.searchApiKeys?.tavily, brave: !!session.searchApiKeys?.brave,
  }, { headers });
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  validateOrigin(request);
  const session = await requireAuth(request);
  if (session.currentProjectId || !session.rootFolderId) return new Response(null, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const { provider, query } = parsed.data;
  const apiKey = session.searchApiKeys?.[provider];
  if (!apiKey) return Response.json({ code: "KEY_LOCKED" }, { status: 401, headers });
  const options = { signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]), redirect: "error" as const };
  try {
    const response = provider === "tavily"
      ? await fetch("https://api.tavily.com/search", {
        ...options, method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ query, max_results: 5, search_depth: "basic", auto_parameters: false, include_answer: false, include_raw_content: false }),
      })
      : await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, {
        ...options, headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
      });
    if (!response.ok) return new Response(null, { status: response.status, headers });
    const body = await response.json();
    const hits = provider === "tavily" ? body.results : body.web?.results ?? [];
    if (!Array.isArray(hits)) throw new Error();
    const clean = (value: unknown) => typeof value === "string" ? value.replaceAll(apiKey, "[redacted]").slice(0, 2000) : "";
    const results = hits.filter(hit => typeof hit?.url === "string" && /^https?:\/\//i.test(hit.url)).slice(0, 5)
      .map(hit => ({ title: clean(hit.title), url: clean(hit.url), snippet: clean(hit.content ?? hit.description) }));
    return Response.json({ results }, { headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}
