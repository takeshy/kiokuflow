import assert from "node:assert/strict";
import test from "node:test";
import { availableChatModels } from "./chat-dispatch";
import { DEFAULT_USER_SETTINGS, GEMINI_4_NEON, getAvailableModels, isExternalChatModel, type UserSettings } from "~/types/settings";
import { VERTEX_MODELS } from "~/services/ai/models";

const configured: UserSettings = {
  ...DEFAULT_USER_SETTINGS,
  openai: { encryptedApiKey: "cipher", salt: "salt", enabledModels: ["gpt-6.1-sol", "gpt-6.1-terra"], availableModels: [] },
  compatibleProviders: {
    openrouter: { encryptedApiKey: "cipher", salt: "salt", enabledModels: ["vendor/first", "vendor/second"], availableModels: [] },
    opencodego: { encryptedApiKey: "cipher", salt: "salt", enabledModels: ["glm-5.3"], availableModels: [] },
  },
};

test("chat only offers the active provider even when every provider has saved credentials", () => {
  for (const apiPlan of ["free", "paid"] as const) {
    for (const [selectedModel, expected] of [
      ["gpt-6.1-terra", ["gpt-6.1-sol", "gpt-6.1-terra"]],
      ["openrouter:vendor/second", ["openrouter:vendor/first", "openrouter:vendor/second"]],
      ["opencodego:glm-5.3", ["opencodego:glm-5.3"]],
    ] as const) {
      const settings = { ...configured, apiPlan, selectedModel };
      assert.deepEqual(availableChatModels(null, apiPlan, settings).map((model) => model.name), expected);
    }
    const gemini = { ...configured, apiPlan, selectedModel: getAvailableModels(apiPlan)[0].name };
    assert.deepEqual(availableChatModels(null, apiPlan, gemini), getAvailableModels(apiPlan));
    assert.deepEqual(availableChatModels(null, apiPlan, { ...gemini, selectedModel: null }), getAvailableModels(apiPlan));
  }
});

test("an active provider with no enabled models or credentials has no cross-provider fallback", () => {
  const openai: UserSettings = { ...configured, selectedModel: "gpt-6.1-terra", openai: { ...configured.openai!, enabledModels: [] } };
  assert.deepEqual(availableChatModels(null, "paid", openai), []);
  assert.deepEqual(availableChatModels(null, "paid", { ...openai, openai: undefined }), []);
  for (const provider of ["openrouter", "opencodego"] as const) {
    const settings: UserSettings = { ...configured, selectedModel: `${provider}:missing`, compatibleProviders: { ...configured.compatibleProviders, [provider]: { ...configured.compatibleProviders![provider]!, enabledModels: [] } } };
    assert.deepEqual(availableChatModels(null, "paid", settings), []);
    assert.deepEqual(availableChatModels(null, "paid", { ...settings, compatibleProviders: {} }), []);
  }
});

test("personal Vertex and organization projects keep Gemini/Vertex model restrictions", () => {
  const settings: UserSettings = { ...configured, selectedModel: "gpt-6.1-terra", usePersonalVertex: true };
  const personal = availableChatModels(null, "paid", settings);
  assert.ok(personal.length > 0);
  assert.ok(personal.every((model) => !isExternalChatModel(model.name)));
  const allowed = Object.values(VERTEX_MODELS)[0];
  const project = { projectId: "project", orgId: "org", allowedModels: [allowed, "gpt-6.1-terra"] };
  assert.deepEqual(availableChatModels(project, "free", configured).map((model) => model.name), [allowed]);
  assert.equal(availableChatModels({ ...project, allowedModels: [] }, "free", configured).length, Object.values(VERTEX_MODELS).length);
});

test("Gemini 4 Neon is selectable on paid Gemini API and eligible Vertex projects", () => {
  assert.equal(availableChatModels(null, "free").some(({ name }) => name === GEMINI_4_NEON), false);
  assert.equal(availableChatModels(null, "paid").some(({ name }) => name === GEMINI_4_NEON), true);
  assert.equal(availableChatModels(null, "free", { usePersonalVertex: true }).some(({ name }) => name === GEMINI_4_NEON), true);
  const project = { projectId: "project", orgId: "org", allowedModels: [GEMINI_4_NEON] };
  assert.deepEqual(availableChatModels(project, "free").map(({ name }) => name), [GEMINI_4_NEON]);
});

for (const path of ["openai", "interactions", "personalVertex", "project"] as const) test(`${path} delegates external search only on My Drive and returns the result to the model`, async t => {
  const { startChatStream } = await import("./chat-dispatch");
  const { searchWeb } = await import("~/services/external-search");
  let turns = 0, searches = 0;
  const requests: string[] = [];
  const call = { id: "search", name: "web_search", args: { query: "weather", provider: "brave" } };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === "/api/web-search") {
      searches++;
      assert.deepEqual(body, { provider: "tavily", query: "weather" });
      return Response.json({ results: [{ title: "forecast", url: "https://example.org", snippet: "cloudy" }] });
    }
    requests.push(String(init.body));
    const first = ++turns === 1;
    const event = path === "openai"
      ? { type: "response.completed", response: { output: first ? [{ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.args) }] : [] } }
      : first && path !== "project" ? { type: "requires_action", pendingToolCalls: [call], interactionId: "turn" } : { type: "done" };
    return new Response(`data: ${JSON.stringify(event)}\n\n`);
  });
  const stream = startChatStream({
    settings: { ...configured, apiPlan: "paid", usePersonalVertex: path === "personalVertex" },
    projectSelection: path === "project" ? { projectId: "org", orgId: "test", allowedModels: [] } : null,
    apiKey: null, model: path === "openai" ? "gpt-6.1-sol" : "gemini-3.8-flash",
    canUseProxy: true, messages: [{ role: "user", content: "search", timestamp: 1 }],
    driveToolMode: "none", mcpServerIds: [],
  }, { onWebSearch: query => searchWeb("tavily", query) });
  for await (const chunk of stream) assert.notEqual(chunk.type, "error", chunk.error);
  const tools: { name?: string; type?: string }[] = JSON.parse(requests[0]).tools ?? JSON.parse(requests[0]).extraToolDefinitions;
  assert.equal(tools.some(tool => tool.name === "web_search"), path !== "project");
  assert.equal(tools.some(tool => tool.type === "web_search"), false);
  assert.equal(tools.some(tool => tool.name === "validate_ontology"), false);
  assert.equal(searches, path === "project" ? 0 : 1);
  if (path !== "project") assert.match(requests[1], /cloudy/);
});

for (const path of ["openai", "interactions", "personalVertex", "project"] as const) {
  test(path + " delegates ontology validation and returns the draft to the model with Drive tools off", async t => {
    const { startChatStream } = await import("./chat-dispatch");
    const requests: string[] = [];
    const call = {
      id: "draft", name: "validate_ontology",
      args: { ontology: JSON.stringify({ format: "onto-schema/1", prefix: "https://example.org/shop#", concepts: { Order: {} } }) },
    };
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      requests.push(String(init.body));
      const first = requests.length === 1;
      const event = path === "openai"
        ? { type: "response.completed", response: { output: first ? [{ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.args) }] : [] } }
        : first ? { type: "requires_action", pendingToolCalls: [call], interactionId: "turn" } : { type: "done" };
      return new Response("data: " + JSON.stringify(event) + "\n\n");
    });
    const stream = startChatStream({
      settings: { ...configured, apiPlan: "paid", usePersonalVertex: path === "personalVertex" },
      projectSelection: path === "project" ? { projectId: "org", orgId: "test", allowedModels: [] } : null,
      apiKey: null, model: path === "openai" ? "gpt-6.1-sol" : "gemini-3.8-flash",
      canUseProxy: true, messages: [{ role: "user", content: "validate", timestamp: 1 }],
      driveToolMode: "none", mcpServerIds: [],
    }, { ontology: { activeBundleIds: [], loadOntology: async () => null, lang: "en" } });
    for await (const chunk of stream) assert.notEqual(chunk.type, "error", chunk.error);
    const tools: { name: string }[] = JSON.parse(requests[0]).tools ?? JSON.parse(requests[0]).extraToolDefinitions;
    assert.deepEqual(tools.map(tool => tool.name).filter(name => name?.includes("ontology")),
      ["describe_ontology", "classify_with_ontology", "validate_ontology"]);
    assert.match(requests[1], /type: Ontology/);
  });
}
