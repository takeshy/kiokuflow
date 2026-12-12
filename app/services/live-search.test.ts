import assert from "node:assert/strict";
import test from "node:test";
import { action, loader } from "~/routes/api.web-search";
import { commitSession, getTokens, setTokens, type SessionTokens } from "./session.server";
import { liveToolDefinitions, openAILiveTools } from "./live-tool-definitions";
import { geminiLiveSetup } from "./gemini-live-config";

const tokens: SessionTokens = {
  accessToken: "access", refreshToken: "refresh", expiryTime: Date.now() + 3600000, rootFolderId: "live-search",
  searchApiKeys: { tavily: "synthetic-tavily", brave: "synthetic-brave" }, geminiApiKey: "synthetic-gemini",
};
async function request(body: unknown, patch: Partial<SessionTokens> = {}, previous = new Request("http://localhost")) {
  const session = await setTokens(previous, { ...tokens, ...patch });
  return new Request("http://localhost/api/web-search", {
    method: "POST", headers: { Cookie: (await commitSession(session)).split(";")[0], Origin: "http://localhost" },
    body: JSON.stringify(body),
  });
}
function args(request: Request) { return { request, params: {}, context: {} } as never; }

test("Live reports only key availability and isolates search keys by Drive root", async () => {
  const req = await request({});
  const status = await loader(args(req));
  assert.deepEqual(await status.json(), { gemini: true, openai: false, brave: true, tavily: true });
  assert.equal(status.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await getTokens(req))?.searchApiKeys, tokens.searchApiKeys);
  const switched = await request({}, { rootFolderId: "other" }, req);
  assert.deepEqual((await getTokens(switched))?.searchApiKeys, {});
  const locked = await request({}, { searchApiKeys: {} }, req);
  assert.deepEqual((await getTokens(locked))?.searchApiKeys, {});
});

test("Live rejects locked, project and invalid search requests before contacting a provider", async t => {
  t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected request"));
  const body = { provider: "brave", query: "weather", apiKey: "untrusted" };
  for (const [value, patch, expected] of [
    [body, { searchApiKeys: {} }, 401], [body, { currentProjectId: "org-project" }, 403],
    [{ ...body, provider: "google" }, {}, 400], [{ ...body, query: " " }, {}, 400],
  ] as const) assert.equal((await action(args(await request(value, patch)))).status, expected);
});

for (const provider of ["tavily", "brave"] as const) test(`Live ${provider} uses the session key and sends only the requested query`, async t => {
  const query = "東京 & Paris";
  const secret = tokens.searchApiKeys![provider]!;
  const hits = [{ url: "javascript:void(0)" }, { url: "https://example.com/", title: "Title", description: "test" }];
  let fail = false;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(init.redirect, "error");
    if (provider === "tavily") {
      assert.equal(input, "https://api.tavily.com/search");
      assert.equal(headers.get("Authorization"), "Bearer " + secret);
      assert.equal(JSON.parse(String(init.body)).query, query);
      assert.equal(JSON.parse(String(init.body)).max_results, 5);
    } else {
      assert.equal(input, `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`);
      assert.equal(headers.get("X-Subscription-Token"), secret);
    }
    if (fail) return new Response(secret, { status: 429 });
    return Response.json(provider === "tavily" ? { results: hits } : { web: { results: hits } });
  });
  const run = async () => action(args(await request({ provider, query, apiKey: "untrusted", endpoint: "https://example.org" })));
  assert.deepEqual(await (await run()).json(), { results: [{ title: "Title", url: "https://example.com/", snippet: "test" }] });
  fail = true;
  const failed = await run();
  assert.equal(failed.status, 429);
  assert.equal(await failed.text(), "");
});

test("external search is opt-in on both transports and independent of Google Search", () => {
  assert.deepEqual(liveToolDefinitions({}), []);
  const options = { model: "gemini-4-live", language: "ja" as const, instructions: "", voice: "Kore", externalSearch: true };
  assert.deepEqual(openAILiveTools(options).map(tool => tool.name), ["web_search"]);
  const tools = geminiLiveSetup(options).tools;
  assert.equal(tools?.length, 1);
  assert.equal(tools?.[0].functionDeclarations?.[0].name, "web_search");
  assert.doesNotMatch(JSON.stringify(tools), /googleSearch/);
});
