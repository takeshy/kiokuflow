import { driveSaveTargets, parseLocalSaveSource } from "../drive-save-files";
import assert from "node:assert/strict";
import test from "node:test";
import { handleMcpNode } from "./mcp";
import type { ExecutionContext, WorkflowNode } from "../types";

test("handleMcpNode propagates serverHeaders into returned MCP app info", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;

  globalThis.fetch = async (_url, options) => {
    requestCount += 1;
    const bodyText = typeof options?.body === "string" ? options.body : "";
    const body = bodyText ? JSON.parse(bodyText) as { method?: string; id?: number } : {};

    if (body.method === "server/discover") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            supportedVersions: ["2026-07-28"],
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "mock", version: "1.0.0" },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (body.method === "tools/call") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            content: [],
            structuredContent: false,
            _meta: { ui: { resourceUri: "ui://resource" } },
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    if (body.method === "resources/read") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            contents: [
              {
                uri: "ui://resource",
                mimeType: "text/html",
                text: "<html><body>ok</body></html>",
              },
            ],
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id || 0,
        result: {},
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const node: WorkflowNode = {
    id: "mcp-1",
    type: "mcp",
    properties: {
      confirm: "false",
      url: "https://mcp.example/server",
      tool: "demo_tool",
      headers: "{\"Authorization\":\"Bearer secret-token\"}",
      args: "{\"q\":\"hello\"}",
      saveTo: "toolOutput",
    },
  };

  const context: ExecutionContext = {
    variables: new Map(),
    logs: [],
  };

  try {
    const result = await handleMcpNode(node, context, {
      driveAccessToken: "",
      driveRootFolderId: "",
      driveHistoryFolderId: "",
    });

    assert.equal(context.variables.get("toolOutput"), "false");
    assert.ok(result);
    assert.equal(result?.serverUrl, "https://mcp.example/server");
    assert.deepEqual(result?.toolInput, { q: "hello" });
    assert.deepEqual(result?.serverHeaders, {
      Authorization: "Bearer secret-token",
    });
    assert.equal(requestCount, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("workflow MCP requires approval before sending tools/call; rejection sends nothing", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error("unexpected network call"); };
  const node: WorkflowNode = { id: "guarded", type: "mcp", properties: { url: "https://mcp.example/server", tool: "write", args: "{}" } };
  const context: ExecutionContext = { variables: new Map(), logs: [] };
  const service = { driveAccessToken: "", driveRootFolderId: "" };
  try {
    await assert.rejects(handleMcpNode(node, context, service), /approval required/);
    await assert.rejects(handleMcpNode(node, context, { ...service, mcpApproval: async () => { throw new Error("denied"); } }), /denied/);
    assert.equal(requests, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("MCP workflow exports images and linked files through the approved server", async t => {
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), "https://mcp.example/export");
    const rpc = JSON.parse(String(init.body));
    methods.push(rpc.method);
    const result = rpc.method === "server/discover" ? { supportedVersions: ["2026-07-28"] }
      : rpc.method === "resources/read" ? { contents: [{ uri: rpc.params.uri, blob: "cGRm" }] }
      : { content: [
        { type: "image", mimeType: "image/png", data: "cG5n" },
        { type: "image", mimeType: "image/jpeg", data: "anBn" },
        { type: "resource_link", uri: "export://resource/1", mimeType: "application/pdf", name: "../report.pdf" },
      ] };
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
  });
  const context: ExecutionContext = { variables: new Map(), logs: [] };
  const properties = { url: "https://mcp.example/export", tool: "export", confirm: "false", saveImageTo: "photos", saveFileTo: "files", saveTo: "caption" };
  await handleMcpNode({ type: "mcp", id: "export", properties }, context, { driveAccessToken: "", driveRootFolderId: "" });
  assert.equal(context.variables.get("caption"), "");
  const files = JSON.parse(String(context.variables.get("files")));
  const images = JSON.parse(String(context.variables.get("photos")));
  assert.deepEqual(images.map((image: {data: string}) => image.data), ["cG5n", "anBn"]);
  assert.deepEqual(driveSaveTargets(files, "Exports/").map(target => target.name), ["Exports/mcp-file-1.png", "Exports/mcp-file-2.jpg", "Exports/report.pdf"]);
  assert.equal(files[2].data, "cGRm");
  assert.deepEqual(methods, ["server/discover", "tools/call", "resources/read"]);
  assert.throws(() => driveSaveTargets(files, "one.png"), /directory/);
  assert.throws(() => driveSaveTargets([files[0], files[0]], "Exports/"), /Duplicate/);
});

test("drive-save keeps ordinary JSON arrays as local text and accepts an empty export directory", () => {
  for (const json of ['["row"]', "[1,2]"]) {
    const targets = driveSaveTargets(parseLocalSaveSource(json, "rows.json"), "rows.json");
    assert.equal(targets[0].file.data, json);
  }
  for (const path of ["Exports/", "existing.pdf"]) {
    assert.deepEqual(driveSaveTargets(parseLocalSaveSource("[]", path), path), []);
  }
});
