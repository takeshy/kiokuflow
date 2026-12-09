import assert from "node:assert/strict";
import test from "node:test";
import { buildGenerationConfig, buildToolResultInput, buildInteractionsTools, streamInteraction } from "./gemini-interactions.server";
import { GEMINI_4_NEON, type ToolDefinition } from "~/types/settings";

const functionTool: ToolDefinition = {
  name: "read_document",
  description: "Read a document",
  parameters: {
    type: "object",
    properties: {},
    required: [],
  },
};

test("Google Search is exclusive in Interactions API requests", () => {
  const tools = buildInteractionsTools(
    [functionTool],
    true,
    "gemini-3.8-flash",
  );

  assert.deepEqual(tools, [{ type: "google_search" }]);
});

test("function tools remain enabled without Google Search", () => {
  const tools = buildInteractionsTools(
    [functionTool],
    false,
    "gemini-3.8-flash",
  );

  assert.equal(tools.length, 1);
  assert.equal(tools[0]?.type, "function");
});

test("Gemini 4 Neon streams continued responses and reports combined token costs", async (t) => {
  const requests: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(await request.json());
    const first = requests.length === 1;
    const id = first ? "segment-1" : "segment-2";
    const events = [
      { event_type: "interaction.created", interaction: { id, status: "in_progress" } },
      { event_type: "step.delta", index: 0, delta: { type: "text", text: first ? "First" : "Second" } },
      {
        event_type: "interaction.completed",
        interaction: {
          id,
          status: first ? "requires_continuation" : "completed",
          ...(first ? { continuation_token: "next" } : {}),
          usage: { total_input_tokens: 100, total_cached_tokens: 40, total_output_tokens: 20, total_thought_tokens: 10 },
        },
      },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  });

  const chunks = [];
  for await (const chunk of streamInteraction({
    apiKey: "test-key",
    model: GEMINI_4_NEON,
    input: [{ type: "user_input", content: [{ type: "text", text: "Hello" }] }],
    generationConfig: buildGenerationConfig(GEMINI_4_NEON, "xhigh"),
  })) {
    chunks.push(chunk);
  }

  assert.equal(requests.length, 2);
  assert.equal(requests[0].model, GEMINI_4_NEON);
  assert.deepEqual(requests[0].generation_config, { thinking_level: "xhigh", thinking_summaries: "auto" });
  assert.equal(requests[1].continuation_token, "next");
  assert.deepEqual(chunks.map(({ type, content }) => [type, content]), [
    ["text", "First"], ["text", "Second"], ["done", undefined],
  ]);
  const done = chunks.at(-1);
  assert.equal(done?.interactionId, "segment-2");
  assert.equal(done?.usage?.inputTokens, 200);
  assert.equal(done?.usage?.outputTokens, 40);
  assert.equal(done?.usage?.thinkingTokens, 20);
  assert.ok(Math.abs((done?.usage?.totalCost ?? 0) - 0.001272) < 1e-12);
});

test("Interactions resumes MCP calls with text and native image parts", () => {
  const media = { textResult: "preview", mcpImages: [{ mimeType: "image/png", data: "cG5n" }] };
  assert.deepEqual(buildToolResultInput([{ name: "mcp_test_preview", callId: "map", result: media }]), [
    { type: "function_result", name: "mcp_test_preview", call_id: "map",
      result: [{ type: "text", text: "preview" }, { type: "image", mime_type: "image/png", data: "cG5n" }] },
  ]);
});
