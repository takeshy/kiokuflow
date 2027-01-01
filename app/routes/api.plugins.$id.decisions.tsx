import type { Route } from "./+types/api.plugins.$id.decisions";
import { GEMINI_DECISION_MODEL, parseDecisionQuestions, requestDecisionBatch } from "~/engine/decision";
import { getValidTokens } from "~/services/google-auth.server";
import { isLocalPlugin } from "~/services/local-plugins.server";
import { requireAuth } from "~/services/session.server";
import { getSettings } from "~/services/user-settings.server";
import type { PluginDecisionModel } from "~/types/plugin";
import { validateOrigin } from "~/utils/security";

/** Parse the same bounded text-only request on both hosts. */
function parsePluginDecision(input: unknown, questions: unknown) {
  if (typeof input !== "string" || new TextEncoder().encode(JSON.stringify({ input, questions })).length > 32768) {
    throw new Error("Expected a text decision request up to 32 KiB");
  }
  const parsed = parseDecisionQuestions(questions);
  if (Object.keys(parsed).length > 64 || Object.values(parsed).some(q =>
    "criteria" in q && Object.keys(q.criteria).length > 255)) {
    throw new Error("Too many decision questions or criteria");
  }
  return { input, questions: parsed };
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  validateOrigin(request);
  const session = await requireAuth(request);
  if (session.currentProjectId || !session.rootFolderId) return new Response(null, { status: 403 });
  if (!/^[a-zA-Z0-9_-]+$/.test(params.id)) return new Response(null, { status: 400 });
  if (Number(request.headers.get("content-length")) > 65536) return new Response(null, { status: 413 });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("action" in body) ||
      (body.action !== "listModels" && body.action !== "requestDecisions")) return new Response(null, { status: 400 });
  const { tokens, setCookieHeader } = await getValidTokens(request, session);
  const headers = { "Cache-Control": "no-store", ...(setCookieHeader ? { "Set-Cookie": setCookieHeader } : {}) };
  const settings = await getSettings(tokens.accessToken, session.rootFolderId);
  const plugin = settings.plugins?.find(item => item.id === params.id);
  if (!isLocalPlugin(params.id) && !(plugin?.enabled && plugin.permissions?.includes("decisions"))) {
    return new Response(null, { status: 403, headers });
  }

  const keys = { gemini: tokens.geminiApiKey, jev: tokens.jevApiKey, openrouter: tokens.compatibleApiKeys?.openrouter };
  const options: PluginDecisionModel[] = [
    { id: GEMINI_DECISION_MODEL, label: "Gemini Decision 2", provider: "gemini" },
    settings.jev?.useOpenRouter
      ? { id: "~typesafe/jev-latest", label: "JEV (OpenRouter)", provider: "openrouter" }
      : { id: "jev-latest", label: "JEV (TypeSafe)", provider: "jev" },
  ];
  const models = options.filter(model => keys[model.provider]?.trim());
  if (body.action === "listModels") return Response.json(models, { headers });
  if (!("modelId" in body && "input" in body && "questions" in body)) return new Response(null, { status: 400, headers });
  const selected = models.find(model => model.id === body.modelId);
  if (!selected) return new Response(null, { status: 400, headers });
  let parsed: ReturnType<typeof parsePluginDecision>;
  try {
    parsed = parsePluginDecision(body.input, body.questions);
  } catch {
    return new Response(null, { status: 400, headers });
  }
  try {
    const provider = selected.provider;
    const { answers } = await requestDecisionBatch(parsed.input, parsed.questions,
      { provider, apiKey: keys[provider]!, fetchImpl: fetch }, request.signal);
    return Response.json({ answers }, { headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}
