import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Firestore } from "@google-cloud/firestore";
import { google } from "googleapis";
import { action as obsidianTokenAction } from "./api.obsidian.token";
import { action as settingsAction } from "./settings";
import { setTokens, commitSession } from "~/services/session.server";
import { clearSettingsCache } from "~/services/user-settings.server";
import { DEFAULT_USER_SETTINGS } from "~/types/settings";
import { SETTINGS_FILE_NAME } from "~/services/sync-diff";

// External sync is free on every plan: neither minting the token nor
// refreshing it may look up a Hubwork subscription.
function hosted(t: TestContext) {
  const previous = process.env.KIOKUFLOW_RUNTIME;
  process.env.KIOKUFLOW_RUNTIME = "hosted"; clearSettingsCache();
  t.after(() => { clearSettingsCache(); if (previous === undefined) delete process.env.KIOKUFLOW_RUNTIME; else process.env.KIOKUFLOW_RUNTIME = previous; });
  t.mock.method(Firestore.prototype, "collection", () => assert.fail("External sync must not look up a subscription"));
}

const args = (request: Request) => ({ request, params: {}, context: {} }) as never;

test("hosted free accounts can generate an external sync token", async t => {
  hosted(t);
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "www.googleapis.com");
    if (url.pathname.endsWith("/settings-file")) return Response.json(DEFAULT_USER_SETTINGS);
    return Response.json({ files: [{ id: "settings-file", name: SETTINGS_FILE_NAME, mimeType: "application/json" }] });
  });
  const url = "http://localhost:8132/settings";
  const session = await setTokens(new Request(url), { rootFolderId: "free-root", accessToken: "synthetic-access", refreshToken: "synthetic-refresh", expiryTime: Date.now() + 3600_000, email: "free@example.test" });
  const request = new Request(url, {
    method: "POST",
    headers: { Cookie: (await commitSession(session)).split(";")[0], Origin: "http://localhost:8132", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ _action: "generateMigrationToken" }),
  });
  const response = await settingsAction(args(request));
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(typeof body.migrationToken, "string");
});

test("hosted token refresh for sync clients does not require a plan", async t => {
  hosted(t);
  t.mock.method(google.auth.OAuth2.prototype, "refreshAccessToken", async () => ({
    credentials: { access_token: "refreshed-access", expiry_date: Date.now() + 3600_000 },
  }));
  const response = await obsidianTokenAction(args(new Request("http://localhost:8132/api/obsidian/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken: "synthetic-refresh", rootFolderId: "free-root" }),
  })));
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.access_token, "refreshed-access");
  assert.ok(body.expires_in > 0);
});
