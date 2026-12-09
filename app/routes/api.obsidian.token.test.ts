import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { google } from "googleapis";
import { checkSyncRefreshLimit, getSyncClientIp } from "~/services/sync-refresh-limit.server";
import { action } from "./api.obsidian.token";

function post(clientAddress: string, body: BodyInit = '{"refreshToken":"synthetic","rootFolderId":"legacy"}', headers?: HeadersInit) {
  const request = new Request("http://localhost/api/obsidian/token", {
    method: "POST", body, headers, duplex: "half",
  } as RequestInit);
  return action({ request, params: {}, context: { clientAddress } } as Parameters<typeof action>[0]);
}

test("uses the trusted right side of the forwarded chain and the direct peer on a standalone server", () => {
  const client = "198.51.100.40";
  const loadBalancer = "203.0.113.10";
  const incoming = "192.0.2.5, 192.0.2.6";
  const cloudChain = `${incoming}, ${client}, ${loadBalancer}`;
  const vmChain = `${cloudChain}, 35.191.1.10`;
  const gateway = "172.28.1.1";
  const metadata = gateway + ":8088";
  const direct = "192.0.2.7";
  assert.equal(getSyncClientIp(vmChain, "::ffff:" + gateway, true, false, metadata), client);
  assert.equal(getSyncClientIp(vmChain, gateway, true, false, ""), gateway);
  assert.equal(getSyncClientIp(vmChain, direct, true, false, metadata), direct);
  assert.equal(getSyncClientIp(vmChain, gateway, false, false, metadata), gateway);
  assert.equal(getSyncClientIp(`${cloudChain}, ${direct}`, gateway, true, false, metadata), gateway);
  assert.equal(getSyncClientIp(cloudChain, "169.254.1.1", true, true), client);
  assert.equal(getSyncClientIp(cloudChain, direct, true, true), direct);
  assert.equal(getSyncClientIp(cloudChain, undefined, true, true), "unknown");
});

test("rejects oversized bodies before Google, including streamed bodies without Content-Length", async t => {
  t.mock.method(google.auth.OAuth2.prototype, "refreshAccessToken", () => assert.fail("Reached Google"));
  const payload = new TextEncoder().encode("x".repeat(8 * 1024));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(payload);
      controller.enqueue(Uint8Array.of(0));
      controller.close();
    },
  });
  const declared = await post("192.0.2.1", "{}", { "Content-Length": "8193" });
  const streamed = await post("192.0.2.1", body);
  for (const response of [declared, streamed]) {
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("Connection"), "close");
  }
  assert.equal((await post("192.0.2.1", "null")).status, 400);
});

test("the Google request is cancelled at the deadline with no SDK retry", async t => {
  const timeout = new AbortController();
  t.mock.method(AbortSignal, "timeout", (delay: number) => {
    assert.equal(delay, 5_000);
    return timeout.signal;
  });
  const transport = new google.auth.OAuth2().transporter;
  const adapter = t.mock.method(Object.getPrototypeOf(transport), "_defaultAdapter", async (options: {
    signal: AbortSignal;
    retry: boolean;
    retryConfig: { retry: number };
  }) => {
    assert.equal(options.retry, false);
    assert.equal(options.retryConfig.retry, 0);
    assert.equal(options.signal.aborted, false);
    await setImmediate();
    timeout.abort(new DOMException("Synthetic timeout", "TimeoutError"));
    options.signal.throwIfAborted();
  });
  const response = await post("192.0.2.2");
  assert.equal(response.status, 504);
  assert.deepEqual(await response.json(), { error: "Google token refresh timed out" });
  assert.equal(adapter.mock.callCount(), 1);
});

test("applies an IP ceiling and a shared ceiling before parsing or forwarding", async t => {
  const start = performance.now() + 60_000;
  t.mock.method(performance, "now", () => start);
  const oauth = t.mock.method(google.auth.OAuth2.prototype, "refreshAccessToken", async () => ({
    credentials: { access_token: "synthetic-access", expiry_date: Date.now() + 3_600_000 },
  }));
  const firstIp = "198.51.100.10";
  for (let i = 0; i < 30; i++) {
    assert.equal((await post(firstIp)).status, 200);
  }
  const perIp = await post(firstIp, "{");
  assert.equal(perIp.status, 429);
  assert.equal(perIp.headers.get("Connection"), "close");
  assert.ok(Number(perIp.headers.get("Retry-After")) > 0);
  const callsBeforeOtherIps = oauth.mock.callCount();
  for (let i = 0; i < 270; i++) {
    assert.equal((await post(`203.0.113.${1 + (i % 20)}`)).status, 200);
  }
  const global = await post("198.51.100.99");
  assert.equal(global.status, 429);
  assert.ok(Number(global.headers.get("Retry-After")) > 0);
  assert.equal(callsBeforeOtherIps, 30);
  assert.equal(oauth.mock.callCount(), 300);
  assert.equal(checkSyncRefreshLimit(firstIp, start + 60_000), undefined);
});
