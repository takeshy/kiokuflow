import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { Header } from "~/components/ide/Header";

test("the settings link signals a pending navigation until the loader finishes", async () => {
  const noop = () => {};
  const header = createElement(Header, {
    rightPanel: "chat", setRightPanel: noop, activeFileId: null, isOffline: true,
    syncStatus: "idle", lastSyncTime: null, syncError: null, syncConflicts: [],
    localModifiedCount: 0, remoteModifiedCount: 0, onPush: noop, onPull: noop, onShowConflicts: noop,
  });
  const ready = Promise.withResolvers<null>();
  const router = createMemoryRouter([
    { path: "/", element: header },
    { path: "/settings", loader: () => ready.promise, element: createElement("main", null, "Settings page") },
  ]);
  const render = () => renderToStaticMarkup(createElement(RouterProvider, { router }));
  assert.match(render(), /href="\/settings"/);
  const navigation = router.navigate("/settings");
  assert.match(render(), /title="Opening settings…"/);
  ready.resolve(null);
  await navigation;
  assert.match(render(), /Settings page/);
  router.dispose();
});

test("the service worker leaves settings and route discovery to the network even when the IDE is cached", async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const cachedIDE = new Response("Cached IDE");
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), {
    URL,
    navigator: { onLine: false },
    caches: { match: async (url: string) => url === "/" ? cachedIDE : undefined },
    self: { addEventListener: handlers.set.bind(handlers) },
  });
  function intercept(path: string) {
    let result: Promise<Response> | undefined;
    handlers.get("fetch")!({
      request: { method: "GET", mode: "navigate", url: "https://kiokuflow.example" + path },
      respondWith: (response: Promise<Response>) => { result = response; },
    });
    return result;
  }
  assert.equal(await intercept("/?file=example"), cachedIDE);
  for (const path of ["/settings", "/settings/?tab=general", "/settings.data", "/__manifest?paths=/settings"]) {
    assert.equal(intercept(path), undefined, path);
  }
});
