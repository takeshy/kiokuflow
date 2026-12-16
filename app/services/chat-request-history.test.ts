import assert from "node:assert/strict";
import test from "node:test";
import type { Attachment, Message } from "~/types/chat";
import { buildInteractionInput } from "./gemini-interactions.server";
import { messagesToOpenAIInput } from "./openai-chat";
import { lastRetainedFileId, chatContinuation, chatRequestHistory } from "./chat-request-history";
import { chooseChatAdditions } from "./chat-routing";

const image = (name: string, data: string): Attachment => ({ name, data, type: "image", mimeType: "image/png" });
const past: Message = { role: "user", content: "old", timestamp: 1, attachments: [image("a", "YQ=="), image("b", "Yg==")] };
const reply: Message = { role: "assistant", content: "answer", timestamp: 2, interactionId: "old-session" };
const latest: Message = { role: "user", content: "new", timestamp: 3, attachments: [image("a", "YQ==")] };

test("finite history suppresses continuation, budgets older attachments and preserves the saved conversation", () => {
  const messages = [past, reply, latest];
  assert.deepEqual(chatRequestHistory(messages, 0, 0), [latest]);
  assert.deepEqual(chatRequestHistory(messages, 1), [reply, latest]);
  assert.equal(chatContinuation([past, reply], 0), undefined);
  assert.equal(chatContinuation([past, reply], 1), undefined);
  assert.equal(chatContinuation([past, reply]), "old-session");
  assert.equal(chatContinuation([reply, past]), undefined);
  const history = chatRequestHistory(messages, null, 4);
  assert.deepEqual(history[0].attachments?.map(a => a.name), ["b"]);
  assert.deepEqual(chatRequestHistory(messages, null, 3)[0].attachments, []);
  for (const input of [buildInteractionInput(history), messagesToOpenAIInput(history)]) {
    assert.match(JSON.stringify(input), /Yg==/);
    assert.match(JSON.stringify(input), /YQ==/);
  }
  assert.equal(past.attachments?.length, 2);
});

test("routing receives metadata and the bounded conversation, never attachment contents or unlisted additions", async t => {
  const candidates = [{ kind: "skill" as const, id: "test", name: "Test", description: "Test skill" }];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body.catalog, [{ kind: "skill", name: "Test", description: "Test skill" }]);
    assert.deepEqual(body.conversation, [{ role: "user", content: "new", attachments: [{ name: "a", type: "image" }] }]);
    return Response.json({ selected: [0, 10] });
  });
  assert.deepEqual(await chooseChatAdditions(candidates, chatRequestHistory([past, reply, { ...latest, draftContent: "new", content: "expanded note contents" }], 0), new AbortController().signal), candidates);
});

test("routing uses the saved provider and unlocked key, and returns only matching candidate indexes", async t => {
  const { action } = await import("~/routes/api.chat.routing");
  const { clearSettingsCache } = await import("./user-settings.server");
  const { DEFAULT_USER_SETTINGS } = await import("~/types/settings");
  const { setTokens, commitSession } = await import("./session.server");
  clearSettingsCache();
  t.after(clearSettingsCache);
  const session = await setTokens(new Request("https://app.example"), {
    accessToken: "test", refreshToken: "test", expiryTime: Date.now() + 3600000,
    rootFolderId: "chat-route-test", geminiApiKey: "test-routing",
  });
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) return Response.json({ files: [{ id: "settings", name: "settings.json" }] });
    if (url.startsWith("https://www.googleapis.com/drive/v3/files/settings")) return Response.json({ ...DEFAULT_USER_SETTINGS, chatRouting: "gemini" });
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/decisions");
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "test-routing");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "gemini-decision-2");
    assert.deepEqual(Object.keys(body.questions), ["candidate_0", "candidate_1"]);
    return Response.json({ answers: { candidate_0: { type: "choice", choice: "false" }, candidate_1: { type: "choice", choice: "true" } } });
  });
  const request = new Request("https://app.example/api/chat/routing", { method: "POST",
    headers: { Origin: "https://app.example", Cookie: (await commitSession(session)).split(";")[0] },
    body: JSON.stringify({ conversation: [{ role: "user", content: "Find my notes" }], catalog: [
      { kind: "skill", name: "Canvas", description: "Draw nodes" }, { kind: "knowledge", name: "Notes", description: "Read notes" },
    ] }),
  });
  const response = await action({ request, params: {}, context: {} } as never);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { selected: [1] });
});

test("the active-file hint expires with the request window", () => {
  const messages = [{ ...past, content: "[Currently open file: notes.md, fileId: notes]" }, reply];
  assert.equal(lastRetainedFileId(messages, 0), null);
  assert.equal(lastRetainedFileId(messages, 1), null);
  assert.equal(lastRetainedFileId(messages, 2), "notes");
  assert.equal(lastRetainedFileId(messages), "notes");
});

test("paid Gemini POST replays retained tool results with their calls", async t => {
  const { executeInteractionsChat } = await import("~/hooks/useInteractionsChat");
  const assistant: Message = {
    ...reply, toolCalls: [{ id: "r", name: "read_drive_file", args: { path: "notes.md" } }],
    toolResults: [{ toolCallId: "r", result: { text: "Friday" } }],
  };
  const messages = chatRequestHistory([past, assistant, latest], 1);
  const fetchMock = t.mock.method(globalThis, "fetch", async (_url: unknown, _init: RequestInit) =>
    new Response('data: {"type":"done"}\n\n'));
  const stream = executeInteractionsChat({ model: "gemini-3-flash-preview", canUseProxy: true,
    messages, driveToolMode: "none", mcpServerIds: [], previousInteractionId: chatContinuation([past, assistant], 1) });
  for await (const chunk of stream) assert.equal(chunk.type, "done");
  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/chat/interactions");
  const body = JSON.parse(String(init.body));
  assert.equal(body.previousInteractionId, undefined);
  assert.equal(body.messages.length, 2);
  assert.deepEqual(body.messages[0].toolCalls, assistant.toolCalls);
  assert.deepEqual(body.messages[0].toolResults, assistant.toolResults);
});

test("routing drops malformed candidates and caps the payload with stable result indexes", async t => {
  const candidates = Array.from({ length: 202 }, (_, i) => ({
    kind: "skill" as const, id: String(i), name: "Skill " + i, description: "Description",
  }));
  Object.assign(candidates[0], { description: true });
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const { catalog } = JSON.parse(String(init.body));
    assert.equal(catalog.length, 200);
    assert.equal(catalog[0].name, "Skill 1");
    assert.equal(catalog.at(-1).name, "Skill 200");
    return Response.json({ selected: [0, 199, 200] });
  });
  assert.deepEqual(await chooseChatAdditions(candidates, [latest], new AbortController().signal), [candidates[1], candidates[200]]);
});

test("OKF routing uses only the bundle name and explicit frontmatter description", async t => {
  await import("fake-indexeddb/auto");
  const { setCachedFile, setCachedRemoteMeta } = await import("./indexeddb-cache");
  const { discoverOkfBundles } = await import("./okf-loader");
  const files: Record<string, { name: string; modifiedTime: string; md5Checksum: string; mimeType: string }> = {};
  for (const [id, frontmatter] of [["A", "title: Alpha"], ["B", "description: Public summary"], ["C", ""]]) {
    files[id] = { name: `Knowledge/${id}/index.md`, modifiedTime: "", md5Checksum: "", mimeType: "text/markdown" };
    await setCachedFile({ fileId: id, content: `---\n${frontmatter}\n---\nPrivate notes`, cachedAt: 1, md5Checksum: "", modifiedTime: "" });
  }
  await setCachedRemoteMeta({ id: "current", files, rootFolderId: "routing-test", lastUpdatedAt: "", cachedAt: 1 });
  const bundles = await discoverOkfBundles("Knowledge");
  const send = t.mock.method(globalThis, "fetch", async (_url: unknown, _init: RequestInit) => Response.json({ selected: [] }));
  await chooseChatAdditions(bundles.map(bundle => ({ ...bundle, kind: "knowledge", description: bundle.description || bundle.name })), [latest], new AbortController().signal);
  const body = JSON.parse(String(send.mock.calls[0].arguments[1].body));
  assert.deepEqual(body.catalog.map((item: { description: string }) => item.description), ["Alpha", "Public summary", "C"]);
  assert.doesNotMatch(JSON.stringify(body), /Private notes/);
});
