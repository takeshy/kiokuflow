import assert from "node:assert/strict";
import crypto from "node:crypto";
import test, { type TestContext } from "node:test";
import { google } from "googleapis";
import { applyEdits, normalizePath, normalizeSharedFolder } from "./files.server";
import { exchangeToken, issueCode, readAccessToken, readAuthorizationRequest, redirectBack, registerClient } from "./oauth.server";
import { addConnection, listConnections, removeConnection } from "./connections.server";
import { handleMcpRequest } from "./server.server";
import { computeSyncDiff } from "~/services/sync-diff";
import { remoteChangedSincePushSnapshot } from "~/services/sync-push-guard";
import { handleRagAction, defaultRagDeps } from "~/services/sync-rag.server";

process.env.GOOGLE_REDIRECT_URI = "https://app.example/auth/google/callback";
process.env.KIOKUFLOW_RUNTIME = "local";

const CALLBACK = "https://ai.example/callback";
const VERIFIER = "v".repeat(43);
const md5 = (text: string) => crypto.createHash("md5").update(text).digest("hex");

/** Drive's REST API, as far as these tools use it. */
function fakeDrive(t: TestContext, seed: Record<string, string>) {
  const files = new Map(Object.entries({ "settings.json": "{}", ...seed }).map(([name, content], i) => [`id-${i}`, { name, content, parent: "root" }]));
  files.set("connection", { name: "c.json", content: "{}", parent: "connections" });
  const reads: string[] = [];
  const view = (id: string) => {
    const file = files.get(id)!;
    return { id, name: file.name, mimeType: "text/markdown", md5Checksum: md5(file.content), size: String(Buffer.byteLength(file.content)), modifiedTime: "2026-12-01T00:00:00.000Z", createdTime: "2026-12-01T00:00:00.000Z", parents: [file.parent] };
  };
  t.mock.method(google.auth.OAuth2.prototype, "refreshAccessToken", async () => ({ credentials: { access_token: "google-access", expiry_date: Date.now() + 3600_000 } }));
  t.mock.method(globalThis, "fetch", async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input)), id = /\/files\/([^/?]+)/.exec(url.pathname)?.[1], body = String(init.body ?? "");
    if (init.method === "DELETE") return new Response(null, { status: files.delete(id!) ? 204 : 404 });
    if (init.method === "POST" || init.method === "PATCH") {
      const part = /\r?\n\r?\n(\{[\s\S]*?\})\r?\n--/.exec(body), info = part ? JSON.parse(part[1]) : body.startsWith("{") && !url.pathname.startsWith("/upload") ? JSON.parse(body) : {};
      const target = id ?? `id-${files.size}`;
      const content = part ? body.slice(body.indexOf(part[1]) + part[1].length).replace(/^\r?\n--[^\r\n]*\r?\n[\s\S]*?\r?\n\r?\n/, "").replace(/\r?\n--[^\r\n]*--\s*$/, "") : url.pathname.startsWith("/upload") ? body : "";
      const old = files.get(target);
      files.set(target, { name: info.name ?? old?.name, content, parent: info.parents?.[0] ?? old?.parent ?? "root" });
      return Response.json(view(target));
    }
    if (id) {
      if (!files.has(id)) return Response.json({}, { status: 404 });
      if (url.searchParams.get("alt") !== "media") return Response.json(view(id));
      reads.push(files.get(id)!.name);
      return new Response(files.get(id)!.content);
    }
    const q = url.searchParams.get("q") || "", name = /name\s*=\s*'((?:[^'\\]|\\.)*)'/.exec(q)?.[1], parent = /'([^']+)' in parents/.exec(q)?.[1];
    return Response.json({ files: [...files.keys()].filter((key) => (!name || files.get(key)!.name === name) && (!parent || files.get(key)!.parent === parent)).map(view) });
  });
  return { files, reads, content: (name: string) => [...files.values()].find((file) => file.name === name)?.content };
}

function authorization(changes: Record<string, string> = {}, redirectUris = [CALLBACK]) {
  const { client_id } = registerClient({ redirect_uris: redirectUris, client_name: "Test AI" });
  return new URLSearchParams({
    client_id, redirect_uri: redirectUris[0], response_type: "code", state: "s1", code_challenge_method: "S256",
    code_challenge: crypto.createHash("sha256").update(VERIFIER).digest("base64url"), resource: "https://app.example/mcp", ...changes,
  });
}

async function connect(write = true, folder = "drafts", connectionId = "connection") {
  const request = readAuthorizationRequest(authorization());
  const code = issueCode(request, { connectionId, googleRefreshToken: `google-${crypto.randomUUID()}`, rootFolderId: "root", folder, write });
  const form = new URLSearchParams({ grant_type: "authorization_code", code, client_id: request.clientId, redirect_uri: CALLBACK, code_verifier: VERIFIER });
  return { form, clientId: request.clientId, tokens: await exchangeToken(form) };
}

function post(token: string | undefined, method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  return handleMcpRequest(new Request("https://app.example/mcp", {
    method: "POST", headers: { host: "app.example", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
}

async function call(token: string, name: string, args: unknown = {}) {
  const { result } = await (await post(token, "tools/call", { name, arguments: args })).json();
  return { error: result.isError ? result.content[0].text as string : undefined, value: result.structuredContent };
}

test("a code works once, only for its client, address and verifier", async (t) => {
  fakeDrive(t, {});
  const { form, clientId, tokens } = await connect();
  await assert.rejects(exchangeToken(form), { code: "invalid_grant" });
  for (const [key, value] of [["code_verifier", "x".repeat(43)], ["redirect_uri", "https://evil.example/"], ["client_id", "other"]]) {
    const request = readAuthorizationRequest(authorization());
    const code = issueCode(request, { connectionId: "c", googleRefreshToken: "g", rootFolderId: "root", folder: "drafts", write: true });
    const wrong = new URLSearchParams({ grant_type: "authorization_code", code, client_id: request.clientId, redirect_uri: CALLBACK, code_verifier: VERIFIER, [key]: value });
    await assert.rejects(exchangeToken(wrong), { code: "invalid_grant" }, key);
  }
  const refresh = (changes = {}) => exchangeToken(new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId, ...changes }));
  assert.equal((await refresh()).scope, "files:read files:write");
  await assert.rejects(refresh({ client_id: "other" }), { code: "invalid_grant" });
  await assert.rejects(refresh({ refresh_token: tokens.access_token }), { code: "invalid_grant" });
  await assert.rejects(refresh({ resource: "https://other.example/mcp" }), { code: "invalid_target" });
});

test("tokens expire, and one kind never passes as another", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { tokens } = await connect();
  const read = (token: string) => readAccessToken(new Request("https://app.example/mcp", { headers: { authorization: `Bearer ${token}` } }));
  assert.equal(read(tokens.access_token)?.folder, "drafts");
  assert.equal(read(tokens.refresh_token), null);
  assert.equal(read(tokens.access_token.slice(0, -2) + "AA"), null);
  t.mock.timers.tick(3_600_001);
  assert.equal(read(tokens.access_token), null);
});

test("authorization requests need a registered address, PKCE and this resource", () => {
  assert.equal(readAuthorizationRequest(authorization()).clientName, "Test AI");
  for (const [changes, code] of [
    [{ redirect_uri: "https://evil.example/callback" }, "invalid_redirect_uri"], [{ client_id: "made-up" }, "invalid_client"],
    [{ code_challenge_method: "plain" }, "invalid_request"], [{ resource: "https://evil.example/mcp" }, "invalid_target"],
  ] as const) assert.throws(() => readAuthorizationRequest(authorization(changes)), { code });
  assert.equal(readAuthorizationRequest(authorization({ scope: "files:read" })).wantsWrite, false);
  const loopback = ["http://127.0.0.1:1234/cb"];
  assert.ok(readAuthorizationRequest(authorization({ redirect_uri: "http://127.0.0.1:9999/cb" }, loopback)));
  assert.throws(() => readAuthorizationRequest(authorization({ redirect_uri: "http://127.0.0.1:9999/other" }, loopback)), { code: "invalid_redirect_uri" });
  for (const uri of ["http://ai.example/cb", "javascript:alert(1)", "https://user@ai.example/", "https://ai.example/#x"]) {
    assert.throws(() => registerClient({ redirect_uris: [uri] }), { code: "invalid_redirect_uri" }, uri);
  }
  const back = new URL(redirectBack(readAuthorizationRequest(authorization()), { code: "c" }));
  assert.deepEqual([back.searchParams.get("state"), back.searchParams.get("iss")], ["s1", "https://app.example"]);
});

test("both protocol generations are answered", async (t) => {
  fakeDrive(t, {});
  const { tokens: { access_token: token } } = await connect();
  const { result: legacy } = await (await post(token, "initialize", { protocolVersion: "2025-06-18" })).json();
  assert.equal(legacy.protocolVersion, "2025-06-18");
  assert.equal(legacy.resultType, undefined);
  const meta = (version: string) => ({ _meta: { "io.modelcontextprotocol/protocolVersion": version } });
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" };
  const { result } = await (await post(token, "server/discover", meta("2026-07-28"), headers)).json();
  assert.equal(result.resultType, "complete");
  assert.equal(result.supportedVersions[0], "2026-07-28");
  const mismatch = await post(token, "tools/list", meta("2026-07-28"), headers);
  assert.deepEqual([mismatch.status, (await mismatch.json()).error.code], [400, -32020]);
  const unknown = await post(token, "tools/list", meta("1900-01-01"));
  assert.deepEqual([unknown.status, (await unknown.json()).error.code], [400, -32022]);
  const notification = await handleMcpRequest(new Request("https://app.example/mcp", { method: "POST", headers: { host: "app.example", authorization: `Bearer ${token}` }, body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' }));
  assert.equal(notification.status, 202);
});

test("requests without a token, or for another host, are refused", async () => {
  const response = await post(undefined, "tools/list");
  assert.equal(response.status, 401);
  assert.match(response.headers.get("WWW-Authenticate")!, /resource_metadata="https:\/\/app\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
  await assert.rejects(post((await connect()).tokens.access_token, "tools/list", {}, { host: "site.example" }), (error: Response) => error.status === 404);
  assert.equal((await post((await connect()).tokens.access_token, "tools/list", {}, { origin: "http://evil.example" })).status, 403);
});

test("only the shared folder can be seen or changed", async (t) => {
  const drive = fakeDrive(t, { "drafts/a.md": "alpha", "drafts/sub/b.md": "Beta secret", "private/c.md": "secret", "drafts-old/d.md": "secret", "root.md": "secret" });
  const { access_token: token } = (await connect()).tokens;
  assert.deepEqual((await call(token, "list_files")).value.files.map((file: { path: string }) => file.path), ["drafts/a.md", "drafts/sub/b.md"]);
  assert.deepEqual((await call(token, "search_files", { query: "SECRET" })).value.matches, [{ path: "drafts/sub/b.md", line: 1, text: "Beta secret" }]);
  for (const path of ["private/c.md", "../private/c.md", "drafts/../private/c.md", "drafts-old/d.md", "/root.md", "drafts\\..\\root.md"]) {
    assert.ok((await call(token, "read_file", { path })).error, path);
  }
  assert.ok(!drive.reads.some((name) => !name.startsWith("drafts/") && !["_sync-meta.json", "settings.json"].includes(name)), drive.reads.join());
});

test("an edit is saved in full, with history, or not at all", async (t) => {
  const drive = fakeDrive(t, { "drafts/a.md": "one\ntwo\ntwo\nthree\n" });
  const { access_token: token } = (await connect()).tokens;
  const { value: { version } } = await call(token, "read_file", { path: "drafts/a.md" });
  const edit = (edits: unknown, from = version) => call(token, "edit_file", { path: "drafts/a.md", version: from, edits });
  assert.match((await edit([{ old_text: "one", new_text: "1" }, { old_text: "two", new_text: "2" }])).error!, /more than once/);
  assert.match((await edit([{ old_text: "none", new_text: "" }])).error!, /not found/);
  assert.equal(drive.content("drafts/a.md"), "one\ntwo\ntwo\nthree\n");

  const saved = await edit([{ old_text: "one", new_text: "$& 日本語" }, { old_text: "three", new_text: "3" }]);
  assert.equal(drive.content("drafts/a.md"), "$& 日本語\ntwo\ntwo\n3\n");
  assert.equal(saved.value.warning, undefined);
  const history = JSON.parse(drive.content("drafts%2Fa.md.history.json")!);
  assert.equal(history.entries[0].model, "MCP: Test AI");
  assert.match((await edit([{ old_text: "3", new_text: "4" }])).error!, /changed after you read it/);
  assert.equal((await edit([{ old_text: "3", new_text: "4" }], saved.value.version)).value.changed, true);

  const both = await Promise.all(["5", "6"].map(async (text) => edit([{ old_text: "4", new_text: text }], (await call(token, "read_file", { path: "drafts/a.md" })).value.version)));
  assert.equal(both.filter((result) => result.error).length, 1);
});

test("files are created once, and encrypted or binary files are left alone", async (t) => {
  const drive = fakeDrive(t, { "drafts/locked.md": "---\nencrypted: true\n---\nabc", "drafts/broken.md": "a\uFFFDb" });
  const { access_token: token } = (await connect()).tokens;
  assert.equal((await call(token, "create_file", { path: "new.md", content: "hello" })).value.path, "drafts/new.md");
  assert.equal(drive.content("drafts/new.md"), "hello");
  assert.match((await call(token, "create_file", { path: "drafts/new.md", content: "again" })).error!, /already exists/);
  assert.match((await call(token, "read_file", { path: "drafts/locked.md" })).error!, /encrypted/);
  assert.match((await call(token, "create_file", { path: "drafts/a.png", content: "x" })).error!, /text files/);
  const { value } = await call(token, "read_file", { path: "drafts/broken.md" });
  assert.match((await call(token, "edit_file", { path: "drafts/broken.md", version: value.version, edits: [{ old_text: "a", new_text: "c" }] })).error!, /UTF-8/);
});

test("a read-only connection neither lists nor runs the tools that write", async (t) => {
  const drive = fakeDrive(t, { "drafts/a.md": "alpha" });
  const { access_token: token, scope } = (await connect(false)).tokens;
  assert.equal(scope, "files:read");
  const { result } = await (await post(token, "tools/list")).json();
  assert.deepEqual(result.tools.map((tool: { name: string }) => tool.name), ["list_files", "search_files", "read_file"]);
  assert.match((await call(token, "create_file", { path: "drafts/b.md", content: "x" })).error!, /read-only/);
  assert.equal(drive.content("drafts/b.md"), undefined);
});

test("access removed in the Google account asks the client to connect again", async (t) => {
  t.mock.method(google.auth.OAuth2.prototype, "refreshAccessToken", async () => { throw Object.assign(new Error("secret request"), { response: { data: { error: "invalid_grant" } } }); });
  const response = await post((await connect()).tokens.access_token, "tools/call", { name: "list_files" });
  assert.equal(response.status, 401);
  assert.match(response.headers.get("WWW-Authenticate")!, /invalid_token/);
});

test("paths and folders are checked", () => {
  assert.equal(normalizePath("/a/b.md/"), "a/b.md");
  for (const bad of ["", "/", "a//b", "a/./b", "..", "a\0b", 3]) assert.equal(normalizePath(bad), null);
  assert.equal(normalizeSharedFolder(" notes/work "), "notes/work");
  for (const bad of ["history", "trash/x", "plugins", "node_modules", "", "a/../history"]) assert.equal(normalizeSharedFolder(bad), null, bad);
  assert.equal(applyEdits("aa b", [{ old_text: " b", new_text: "" }]), "aa");
  assert.throws(() => applyEdits("aaa", [{ old_text: "aa", new_text: "" }]), /more than once/);
});

test("files written at the same time all reach the sync metadata", async (t) => {
  const drive = fakeDrive(t, { "drafts/a.md": "alpha" });
  const { access_token: token } = (await connect()).tokens;
  const { version } = (await call(token, "read_file", { path: "drafts/a.md" })).value;
  const results = await Promise.all([
    call(token, "edit_file", { path: "drafts/a.md", version, edits: [{ old_text: "alpha", new_text: "beta" }] }),
    ...["b", "c", "d"].map((name) => call(token, "create_file", { path: `drafts/${name}.md`, content: name })),
  ]);
  assert.deepEqual(results.map((result) => result.error ?? result.value.warning), [undefined, undefined, undefined, undefined]);
  const meta = JSON.parse(drive.content("_sync-meta.json")!);
  const recorded = Object.fromEntries(Object.values(meta.files as Record<string, { name: string; md5Checksum: string }>).map((file) => [file.name, file.md5Checksum]));
  assert.deepEqual([recorded["drafts/a.md"], ...["b", "c", "d"].map((name) => recorded[`drafts/${name}.md`])], ["beta", "b", "c", "d"].map(md5));
});

test("an edit under unpushed browser changes becomes a conflict, and publishing is kept", async (t) => {
  const entry = { name: "drafts/a.md", mimeType: "text/markdown", md5Checksum: md5("alpha"), modifiedTime: "2026-12-01T00:00:00.000Z", shared: true, publicPath: "p" };
  const before = { lastUpdatedAt: "2026-12-01T00:00:00.000Z", files: { "id-1": entry } };
  const drive = fakeDrive(t, { "drafts/a.md": "alpha", "_sync-meta.json": JSON.stringify(before) });
  const { access_token: token } = (await connect()).tokens;
  const { version } = (await call(token, "read_file", { path: "drafts/a.md" })).value;
  await call(token, "edit_file", { path: "drafts/a.md", version, edits: [{ old_text: "alpha", new_text: "beta" }] });
  const after = JSON.parse(drive.content("_sync-meta.json")!);
  assert.deepEqual([after.files["id-1"].shared, after.files["id-1"].publicPath], [true, "p"]);
  assert.deepEqual(computeSyncDiff(before, after, new Set(["id-1"])).conflicts.map((conflict) => conflict.fileId), ["id-1"]);
  assert.deepEqual(computeSyncDiff(before, after, new Set()).toPull, ["id-1"]);
  assert.ok(remoteChangedSincePushSnapshot(entry, after.files["id-1"]));
});

test("two files with one path are both kept, and neither is changed", async (t) => {
  const drive = fakeDrive(t, { "drafts/a.md": "from MCP" });
  drive.files.set("draft", { name: "drafts/a.md", content: "from the browser", parent: "root" });
  const { access_token: token } = (await connect()).tokens;
  assert.match((await call(token, "edit_file", { path: "drafts/a.md", version: "x", edits: [{ old_text: "from", new_text: "" }] })).error!, /Several files/);
  assert.deepEqual([...drive.files.values()].filter((file) => file.name === "drafts/a.md").map((file) => file.content), ["from MCP", "from the browser"]);
});

const ragSettings = (on: boolean, extra = {}) => JSON.stringify({
  ragRegistrationOnPush: on, language: "ja",
  ragSettings: { gemihub: { storeName: "store", files: { "drafts/a.md": { checksum: "old", uploadedAt: 1, fileId: "doc-a", status: "registered" } }, ...extra } },
});

test("with automatic RAG on, changed files wait for the next registration", async (t) => {
  const drive = fakeDrive(t, { "drafts/a.md": "alpha", "settings.json": ragSettings(true, { excludePatterns: ["skip"] }) });
  const { access_token: token } = (await connect()).tokens;
  const { version } = (await call(token, "read_file", { path: "drafts/a.md" })).value;
  const edited = await call(token, "edit_file", { path: "drafts/a.md", version, edits: [{ old_text: "alpha", new_text: "beta" }] });
  assert.equal(edited.value.warning, undefined);
  await call(token, "create_file", { path: "drafts/b.md", content: "new" });
  await call(token, "create_file", { path: "drafts/skip.md", content: "new" });
  const saved = JSON.parse(drive.content("settings.json")!);
  assert.equal(saved.language, "ja");
  const { "drafts/a.md": a, "drafts/b.md": b, ...others } = saved.ragSettings.gemihub.files;
  assert.deepEqual([a.status, a.fileId, b.status, b.fileId, others], ["pending", "doc-a", "pending", null, {}]);

  // The retry that a browser runs after its next Push replaces the old text.
  const registered: unknown[] = [];
  await handleRagAction("ragRetryPending", {}, { validTokens: { accessToken: "g", rootFolderId: "root", geminiApiKey: "k", openaiApiKey: "k" }, jsonWithCookie: Response.json }, {
    ...defaultRagDeps, isCurrentRagIndex: () => true,
    registerSingleFile: async (_key, _store, name, content, old) => {
      registered.push([name, Buffer.from(content as Uint8Array).toString(), old]);
      return { checksum: "new", fileId: "doc-new" } as Awaited<ReturnType<typeof defaultRagDeps.registerSingleFile>>;
    },
  });
  assert.deepEqual(registered, [["drafts/a.md", "beta", "doc-a"], ["drafts/b.md", "new", null]]);
});

test("with automatic RAG off, settings are not written", async (t) => {
  const before = ragSettings(false);
  const drive = fakeDrive(t, { "drafts/a.md": "alpha", "settings.json": before });
  assert.equal((await call((await connect()).tokens.access_token, "create_file", { path: "drafts/b.md", content: "new" })).value.warning, undefined);
  assert.equal(drive.content("settings.json"), before);
});

test("each connection is listed and can be removed on its own", async (t) => {
  const drive = fakeDrive(t, { "drafts/a.md": "alpha" });
  const add = (clientName: string, write: boolean) => addConnection("g", "root", { clientName, host: "ai.example", folder: "drafts", write });
  const [first, second] = [await add("One", true), await add("Two", false)];
  const one = await connect(true, "drafts", first), two = await connect(false, "drafts", second);
  assert.deepEqual((await listConnections("g", "root")).map(({ clientName, write }) => [clientName, write]).sort(), [["One", true], ["Two", false]]);
  assert.equal((await call(one.tokens.access_token, "read_file", { path: "drafts/a.md" })).value.content, "alpha");

  await removeConnection("g", "root", first);
  for (const method of ["tools/list", "initialize"]) assert.equal((await post(one.tokens.access_token, method)).status, 401, method);
  await assert.rejects(exchangeToken(new URLSearchParams({ grant_type: "refresh_token", refresh_token: one.tokens.refresh_token })), { code: "invalid_grant" });
  assert.equal((await post(two.tokens.access_token, "tools/list")).status, 200);
  assert.deepEqual((await listConnections("g", "root")).map((connection) => connection.id), [second]);

  const ordinary = [...drive.files].find(([, file]) => file.name === "drafts/a.md")![0];
  await assert.rejects(removeConnection("g", "root", ordinary), (error: Response) => error.status === 404);
  assert.equal(drive.content("drafts/a.md"), "alpha");
});
