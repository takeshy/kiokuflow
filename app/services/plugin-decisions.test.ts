import assert from "node:assert/strict";
import test from "node:test";
import { action } from "~/routes/api.plugins.$id.decisions";
import { commitSession, setTokens } from "~/services/session.server";
import { clearSettingsCache } from "~/services/user-settings.server";
import { DEFAULT_USER_SETTINGS } from "~/types/settings";

test("plugin decisions check approval on the server, validate batches and keep keys and provider metadata private", async t => {
  const previous = process.env.KIOKUFLOW_RUNTIME;
  process.env.KIOKUFLOW_RUNTIME = "hosted";
  clearSettingsCache();
  t.after(() => {
    if (previous === undefined) delete process.env.KIOKUFLOW_RUNTIME;
    else process.env.KIOKUFLOW_RUNTIME = previous;
    clearSettingsCache();
  });
  let requests = 0;
  let badReply = false;
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) return Response.json({ files: [{ id: "settings", name: "settings.json" }] });
    if (url.startsWith("https://www.googleapis.com/drive/v3/files/settings")) {
      return Response.json({ ...DEFAULT_USER_SETTINGS, plugins: [
        { id: "book", enabled: true, permissions: ["decisions"] },
        { id: "chat", enabled: true, permissions: ["gemini"] },
        { id: "disabled", enabled: false, permissions: ["decisions"] },
      ] });
    }
    requests++;
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/decisions");
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "test-gemini-key");
    assert.equal(JSON.parse(String(init?.body)).questions.category.type, "choice");
    if (badReply) return Response.json({ answers: { category: { type: "choice", choice: "unexpected" } } });
    return Response.json({ answers: {
      category: { type: "choice", choice: "food", confidence: 0.95, probabilities: { food: 0.95, ignored: 1 }, extra: "private" },
      paid: { type: "choice", choice: "true" }, other: { type: "noul", noul: 1 },
    }, debug: "private" });
  });
  const session = await setTokens(new Request("https://app.example"), {
    accessToken: "test-access", refreshToken: "test-refresh", expiryTime: Date.now() + 3600_000,
    rootFolderId: "plugin-decisions-test", email: "test@example.com", geminiApiKey: "test-gemini-key",
  });
  const headers = { Origin: "https://app.example", "Content-Type": "application/json", Cookie: (await commitSession(session)).split(";")[0] };
  const send = (id: string, body: unknown) => action({
    request: new Request("https://app.example/api/plugins/" + id + "/decisions", {
      method: "POST", headers, body: JSON.stringify(body),
    }), params: { id }, context: {},
  } as never);
  const args = {
    action: "requestDecisions", modelId: "gemini-decision-2", input: "Bread", questions: {
      category: { type: "choice", instructions: "Classify", criteria: { food: "Food", other: "Other" } },
      paid: { type: "boolean", instructions: "Paid?" },
    },
  };
  for (const id of ["chat", "absent", "disabled"]) assert.equal((await send(id, args)).status, 403);
  const models = await send("book", { action: "listModels" });
  assert.equal(models.status, 200);
  assert.deepEqual(await models.json(), [{ id: args.modelId, provider: "gemini", label: "Gemini Decision 2" }]);
  for (const change of [{ modelId: "not-a-model" }, { questions: {} }, { input: "あ".repeat(12000) }]) {
    assert.equal((await send("book", { ...args, ...change })).status, 400);
  }
  assert.equal(requests, 0);
  const response = await send("book", args);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { answers: {
    category: { type: "choice", choice: "food", confidence: 0.95, probabilities: { food: 0.95 } },
    paid: { type: "boolean", value: true },
  } });
  badReply = true;
  const failed = await send("book", args);
  assert.equal(failed.status, 502);
  assert.equal(await failed.text(), "");
  assert.equal(requests, 2);
});
