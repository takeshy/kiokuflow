import { MAX_ROUTING_CANDIDATES } from "~/services/chat-routing";
import { z } from "zod";
import type { Route } from "./+types/api.chat.routing";
import { requestDecisions, type DecisionQuestions } from "~/engine/decision";
import { getValidTokens } from "~/services/google-auth.server";
import { requireAuth } from "~/services/session.server";
import { getSettings } from "~/services/user-settings.server";
import { validateOrigin } from "~/utils/security";

const schema = z.object({
  conversation: z.array(z.object({
    role: z.enum(["assistant", "user"]), content: z.string().max(16000),
    attachments: z.array(z.object({ name: z.string().max(1024), type: z.string().max(32) })).max(100).optional(),
  })).min(1).max(3),
  catalog: z.array(z.object({ kind: z.enum(["skill", "server", "knowledge"]), name: z.string().max(1024), description: z.string().max(500) })).min(1).max(MAX_ROUTING_CANDIDATES),
});

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  validateOrigin(request);
  const session = await requireAuth(request);
  if (session.currentProjectId || !session.rootFolderId) return new Response(null, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const { tokens, setCookieHeader } = await getValidTokens(request, session);
  const headers = { "Cache-Control": "no-store", ...(setCookieHeader ? { "Set-Cookie": setCookieHeader } : {}) };
  const settings = await getSettings(tokens.accessToken, session.rootFolderId);
  const provider = settings.chatRouting === "jev" && settings.jev?.useOpenRouter ? "openrouter" : settings.chatRouting;
  if (!provider || provider === "off") return Response.json({ selected: [] }, { headers });
  const apiKey = provider === "gemini" ? tokens.geminiApiKey : provider === "jev" ? tokens.jevApiKey : tokens.compatibleApiKeys?.openrouter;
  if (!apiKey) return Response.json({ selected: [] }, { headers });
  const questions: DecisionQuestions = {};
  const candidates = parsed.data.catalog.map((item, index) => {
    const id = `candidate_${index}`;
    questions[id] = { type: "boolean", instructions: `Select ${id} if its described purpose is relevant to the latest user message. Use recent messages to interpret follow-ups.` };
    return { ...item, id };
  });
  try {
    const answers = await requestDecisions(JSON.stringify({ conversation: parsed.data.conversation, candidates }), questions, { provider, apiKey, fetchImpl: fetch }, request.signal);
    return Response.json({ selected: candidates.flatMap(({ id }, i) => answers[id] === true ? [i] : []) }, { headers });
  } catch {
    return Response.json({ selected: [] }, { status: 502, headers });
  }
}
