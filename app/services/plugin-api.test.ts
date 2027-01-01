import "fake-indexeddb/auto";
import { getCachedFile, getCachedRemoteMeta, setCachedFile, setCachedRemoteMeta } from "./indexeddb-cache";
import assert from "node:assert/strict";
import test from "node:test";
import { createPluginAPI } from "./plugin-api.ts";
import type { PluginSettingsTab, PluginView } from "~/types/plugin";

test("registerView namespaces view IDs with pluginId", () => {
  const views: PluginView[] = [];
  const apiA = createPluginAPI("alpha", "en", {
    onRegisterView: (view) => views.push(view),
    onRegisterSettingsTab: () => {},
  });
  const apiB = createPluginAPI("beta", "en", {
    onRegisterView: (view) => views.push(view),
    onRegisterSettingsTab: () => {},
  });

  const Dummy = () => null;
  apiA.registerView({
    id: "panel",
    name: "Panel A",
    location: "sidebar",
    component: Dummy,
  });
  apiB.registerView({
    id: "panel",
    name: "Panel B",
    location: "main",
    component: Dummy,
  });

  assert.equal(views.length, 2);
  assert.equal(views[0]?.id, "alpha:panel");
  assert.equal(views[1]?.id, "beta:panel");
});

test("registerSettingsTab stamps pluginId", () => {
  const settingsTabs: PluginSettingsTab[] = [];
  const api = createPluginAPI("my-plugin", "ja", {
    onRegisterView: () => {},
    onRegisterSettingsTab: (tab) => settingsTabs.push(tab),
  });

  api.registerSettingsTab({
    component: () => null,
  });

  assert.equal(settingsTabs.length, 1);
  assert.equal(settingsTabs[0]?.pluginId, "my-plugin");
});

test("drive moves only the selected file, preserves bytes and can undo a move", async (t) => {
  const callbacks = { onRegisterView() {}, onRegisterSettingsTab() {} };
  assert.equal(createPluginAPI("test", "en", callbacks, { permissions: [] }).drive, undefined);
  const drive = createPluginAPI("test", "en", callbacks, { permissions: ["drive"] }).drive!;
  const from = "inbox/a.pdf", to = "2026-receipts/06/a.pdf", id = "new:" + from;
  const entry = { name: from, mimeType: "application/pdf", md5Checksum: "", modifiedTime: "" };
  await setCachedRemoteMeta({
    id: "current", rootFolderId: "root", lastUpdatedAt: "", cachedAt: 1,
    files: { [id]: entry, existing: { ...entry, name: "b.pdf" } },
  });
  await setCachedFile({ fileId: id, fileName: from, content: "YWJj", encoding: "base64",
    md5Checksum: "", modifiedTime: "", cachedAt: 1 });
  for (const bad of ["settings.json", "plugins/x/main.js", "../a.pdf", "/a.pdf", "b.pdf"]) {
    await assert.rejects(drive.moveFile!(id, from, bad));
  }
  await assert.rejects(drive.moveFile!(id, "settings.json", to), /protected/);
  await assert.rejects(drive.moveFile!("existing", from, to), /changed/);
  assert.deepEqual(await drive.moveFile!(id, from, to), { id, name: to });
  assert.equal((await getCachedRemoteMeta())?.files[id]?.name, to);
  assert.equal((await getCachedFile(id))?.content, "YWJj");
  assert.equal((await getCachedFile(id))?.fileName, to);
  await drive.moveFile!(id, to, from);
  assert.equal((await getCachedRemoteMeta())?.files[id]?.name, from);

  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.deepEqual(JSON.parse(String(init.body)), { action: "bulkRename", files: [{ fileId: "existing", name: to }] });
    return Response.json({ failedFileIds: [], meta: { lastUpdatedAt: "", files: { existing: { ...entry, name: to } } } });
  });
  assert.deepEqual(await drive.moveFile!("existing", "b.pdf", to), { id: "existing", name: to });
  assert.equal((await getCachedRemoteMeta())?.files.existing.name, to);
});

test("project file moves return the new path as the ID for subsequent operations", async (t) => {
  const { setActiveProjectSelection } = await import("./active-project");
  setActiveProjectSelection({ orgId: "test", projectId: "accounting" });
  t.after(() => setActiveProjectSelection(null));
  const drive = createPluginAPI("test", "en", { onRegisterView() {}, onRegisterSettingsTab() {} }).drive!;
  const from = "a.pdf", to = "receipts/a.pdf";
  const entry = { name: from, mimeType: "application/pdf", md5Checksum: "test", modifiedTime: "2026-01-01" };
  await setCachedRemoteMeta({
    id: "current", rootFolderId: "gcs", lastUpdatedAt: "", cachedAt: 1, files: { [from]: entry },
  });
  await setCachedFile({ fileId: from, fileName: from, content: "YWJj", encoding: "base64",
    md5Checksum: "test", modifiedTime: "2026-01-01", cachedAt: 1 });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    failedFileIds: [], meta: { lastUpdatedAt: "", files: { [to]: { ...entry, name: to } } },
  }));
  assert.deepEqual(await drive.moveFile!(from, from, to), { id: to, name: to });
  assert.equal((await getCachedRemoteMeta())?.files[to]?.name, to);
  assert.equal((await getCachedRemoteMeta())?.files[from], undefined);
  assert.equal((await getCachedFile(to))?.content, "YWJj");
  assert.equal(await getCachedFile(from), undefined);
});

test("Decisions has a separate permission, bound plugin ID and abort signal", async t => {
  const callbacks = { onRegisterView() {}, onRegisterSettingsTab() {} };
  const api = (permissions: string[]) => createPluginAPI("book", "en", callbacks, { source: "github", permissions });
  assert.equal(api(["gemini"]).decisions, undefined);
  assert.equal(api(["decisions"]).gemini, undefined);
  assert.ok(createPluginAPI("local", "en", callbacks, { source: "local" }).decisions);
  const decisions = api(["decisions"]).decisions!;
  const controller = new AbortController();
  const model = { id: "jev-latest", label: "JEV (TypeSafe)", provider: "jev" };
  const args = { input: "A", modelId: model.id, questions: { paid: { type: "boolean" as const, instructions: "Paid?" } } };
  const mock = t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
    assert.equal(url, "/api/plugins/book/decisions");
    assert.equal(init.method, "POST");
    const payload = JSON.parse(String(init.body));
    if (payload.action === "listModels") return Response.json([model]);
    assert.equal(init.signal, controller.signal);
    assert.deepEqual(payload, { action: "requestDecisions", ...args });
    return Response.json({ answers: { paid: { type: "boolean", value: true } } });
  });
  assert.deepEqual(await decisions.listModels(), [model]);
  const reply = await decisions.requestDecisions({ ...args, abortSignal: controller.signal });
  assert.deepEqual(reply.answers.paid, { type: "boolean", value: true });
  controller.abort();
  await assert.rejects(decisions.requestDecisions({ ...args, abortSignal: controller.signal }));
  assert.equal(mock.mock.calls.length, 2);
});
