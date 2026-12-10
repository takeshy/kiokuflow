import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { buildToolResultInput } from "~/services/gemini-interactions.server";
import { setCachedFile } from "~/services/indexeddb-cache";
import { pdfTextForOpenModel, readPdfOutlineOnServer } from "~/services/pdf-text.server";
import { createPdfOutlineReader } from "~/engine/pdfPages";
import { executeInteractionsChat, fitInteractionPdfResults } from "./useInteractionsChat";

async function paper(withBookmarks = true) {
  const doc = await PDFDocument.create();
  const pages = Array.from({ length: 25 }, (_, i) => {
    const page = doc.addPage();
    page.drawText(({ 23: "Introduction", 24: "Background", 25: "Intro ends. Methods" })[i + 1] ?? "Front matter");
    return page;
  });
  if (withBookmarks) {
    const root = doc.context.nextRef();
    const intro = doc.context.nextRef();
    const background = doc.context.nextRef();
    const methods = doc.context.nextRef();
    doc.catalog.set(PDFName.of("Outlines"), root);
    doc.context.assign(root, doc.context.obj({ Type: "Outlines", First: intro, Last: methods, Count: 3 }));
    doc.context.assign(intro, doc.context.obj({
      Title: PDFHexString.fromText("Introduction"), Dest: [pages[22].ref, "Fit"], Parent: root,
      First: background, Last: background, Count: 1, Next: methods,
    }));
    doc.context.assign(background, doc.context.obj({ Title: PDFHexString.fromText("Background"), Dest: [pages[23].ref, "Fit"], Parent: intro }));
    doc.context.assign(methods, doc.context.obj({ Title: PDFHexString.fromText("Methods"), Dest: [pages[24].ref, "Fit"], Parent: root, Prev: intro }));
  }
  return doc.save();
}

test("PDF bookmarks locate a named section, its subsection and the next peer heading", async () => {
  assert.deepEqual(await readPdfOutlineOnServer(await paper()), {
    totalPages: 25,
    outline: [
      { title: "Introduction", depth: 0, page: 23 },
      { title: "Background", depth: 1, page: 24 },
      { title: "Methods", depth: 0, page: 25 },
    ],
  });
  assert.deepEqual(await readPdfOutlineOnServer(await paper(false)), { totalPages: 25, outline: [] });
});

for (const [prompt, endPage, expected] of [
  ["23ページを翻訳して", 23, "[Page 23]\nIntroduction"],
  ["Introductionの節を翻訳して", 25, "[Page 23]\nIntroduction\n\n[Page 24]\nBackground\n\n[Page 25]\nIntro ends. Methods"],
] as const) {
  test(`Interactions sends the PDF pages to the model for ${prompt}`, async (t) => {
    const fileId = "chat-pdf";
    await setCachedFile({ fileId, fileName: "paper.PDF", encoding: "base64", content: Buffer.from(await paper()).toString("base64"), md5Checksum: "", modifiedTime: "", cachedAt: 1 });
    let receivedText = "";
    let requests = 0;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      requests++;
      let chunk;
      if (requests === 1) {
        chunk = { type: "requires_action", interactionId: "turn", pendingToolCalls: [
          { id: "read", name: "read_drive_file", args: { fileId, startPage: 23, endPage } },
        ] };
      } else {
        const [result] = buildToolResultInput(body.toolResults);
        assert.ok(result.type === "function_result" && Array.isArray(result.result));
        const [label, document] = result.result;
        assert.ok(label.type === "text" && document.type === "document" && document.data);
        assert.equal(label.text, `paper (pages 23-${endPage} of 25).pdf`);
        const extracted = await pdfTextForOpenModel({ fileName: "paper.PDF", base64: document.data, startPage: body.toolResults[0].result.__mediaData.startPage });
        receivedText = extracted.content ?? "";
        chunk = { type: "done", interactionId: "turn" };
      }
      return new Response(`data: ${JSON.stringify(chunk)}\n\n`);
    });
    const chunks = [];
    for await (const chunk of executeInteractionsChat({
      model: "gemini-3.8-flash", canUseProxy: true, messages: [{ role: "user", timestamp: 0, content: `${prompt}\n[Currently open file: paper.PDF, fileId: ${fileId}]` }],
      driveToolMode: "readOnly", mcpServerIds: [],
    })) chunks.push(chunk);
    assert.equal(requests, 2);
    assert.equal(receivedText, expected);
    assert.deepEqual(chunks.find(chunk => chunk.type === "tool_result")?.toolResult?.result, {
      mediaFile: `paper (pages 23-${endPage} of 25).pdf`, mimeType: "application/pdf",
    });
  });
}

async function extractPages(texts: string[], startPage = 1) {
  const doc = await PDFDocument.create();
  for (const text of texts) {
    const page = doc.addPage();
    if (text) page.drawText(text.match(/.{1,100}/g)!.join("\n"), { x: 5, y: 800, size: 2, lineHeight: 3 });
  }
  return pdfTextForOpenModel({ fileName: "book.pdf", base64: Buffer.from(await doc.save()).toString("base64"), startPage });
}

test("open models receive a marker for every unreadable page, including the ends of an excerpt", async () => {
  const result = await extractPages(["", "Introduction", "", "Methods", ""], 23);
  for (const page of [23, 25, 27]) assert.ok(result.content?.includes(`[Page ${page}]\n[No extractable text`));
  assert.ok(result.content?.includes("[Page 24]\nIntroduction"));
  assert.ok(result.content?.includes("[Page 26]\nMethods"));
});

test("open model text stops at a complete page and reports a source-page continuation", async () => {
  const text = "Section content ".repeat(80);
  const result = await extractPages(Array(25).fill(text), 23);
  assert.equal(result.truncated, true);
  assert.equal(result.requestedEndPage, 47);
  assert.ok(result.nextPage! > 23 && result.nextPage! <= 47);
  assert.ok(Buffer.byteLength(result.content!) <= 16 * 1024);
  assert.ok(result.content!.includes(`[Page ${result.nextPage! - 1}]`));
  assert.ok(!result.content!.includes(`[Page ${result.nextPage}]`));
});

test("an oversized first page returns an actionable error without a looping continuation", async () => {
  const result = await extractPages(["Body ".repeat(4000)], 23);
  assert.match(result.error ?? "", /Page 23 alone exceeds/);
  assert.equal(result.nextPage, undefined);
});

test("outline load and traversal failures are recoverable tool results and release the document", async () => {
  const result = await readPdfOutlineOnServer(new Uint8Array([1, 2, 3]));
  assert.match(result.error ?? "", /bookmarks/i);
  let destroyed = false;
  const read = createPdfOutlineReader(async () => ({
    pdfjs: { getDocument: () => ({
      promise: Promise.resolve({ getOutline: async () => { throw new Error("bad outline"); } }),
      destroy: async () => { destroyed = true; },
    }) } as never, options: {},
  }));
  assert.match((await read(new Uint8Array())).error ?? "", /page range/i);
  assert.equal(destroyed, true);
});

test("Live bookmark continuations fit even with giant escaped or multibyte titles", async () => {
  const items = Array.from({ length: 1500 }, (_, i) => ({
    title: `${i} ${'日本語"\\\u0001'.repeat(90)}`, dest: [i], items: [],
  }));
  const read = createPdfOutlineReader(async () => ({
    pdfjs: { getDocument: () => ({
      promise: Promise.resolve({ numPages: items.length, getOutline: async () => items }), destroy: async () => {},
    }) } as never, options: {},
  }));
  let first = 1;
  while (first <= items.length) {
    const page = await read(new Uint8Array(), first);
    assert.ok("outline" in page);
    const payload = JSON.stringify({ type: "conversation.item.create", item: { type: "function_call_output", call_id: "x".repeat(200), output: JSON.stringify(page) } });
    assert.ok(Buffer.byteLength(payload) < 16 * 1024);
    assert.ok(page.outline.length > 0);
    for (const entry of page.outline) {
      assert.equal(entry.page, first++);
      assert.equal(entry.titleTruncated, true);
    }
    if (first <= items.length) assert.equal(page.nextBookmark, first);
    else assert.equal(page.truncated, undefined);
  }
});

test("Interactions budgets the serialized resume envelope, all parallel results and UTF-8 history", () => {
  const body = { messages: [{ role: "user", content: "資料".repeat(750_000) }], currentInteractionId: "turn" };
  const base64 = "A".repeat(4 * Math.ceil(13 * 1024 * 1024 / 3));
  const pdf = (callId: string, data: string) => ({ callId, name: "read_drive_file", result: { __mediaData: { fileName: "資料.pdf", mimeType: "application/pdf", base64: data } } });
  const text = { callId: "text", name: "search_drive_files", result: { content: "目次" } };
  const results = [pdf("one", base64), pdf("two", base64), text, pdf("small", "AA==")];
  const fitted = fitInteractionPdfResults(body, results);
  assert.equal(fitted[0], results[0]);
  assert.match(fitted[1].result.error, /Retry separately/);
  assert.equal(fitted[1].callId, "two");
  assert.equal(fitted[2], text);
  assert.equal(fitted[3], results[3]);
  assert.ok(Buffer.byteLength(JSON.stringify({ ...body, toolResults: fitted })) < 32 * 1024 * 1024);
  const small = [pdf("small", "A".repeat(2048))];
  const exact = Buffer.byteLength(JSON.stringify({ ...body, toolResults: small }));
  assert.equal(fitInteractionPdfResults(body, small, exact)[0], small[0]);
  assert.match(fitInteractionPdfResults(body, small, exact - 1)[0].result.error, /fewer pages/);
});

test("parallel large PDF reads resume below the HTTP limit and retry the omitted PDF by page", async (t) => {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Introduction");
  // An unreferenced stream makes the whole document large while the page excerpt stays small.
  doc.context.register(doc.context.stream(new Uint8Array(13 * 1024 * 1024)));
  const content = Buffer.from(await doc.save()).toString("base64");
  for (const fileId of ["parallel-a", "parallel-b"]) {
    await setCachedFile({ fileId, fileName: fileId + ".pdf", content, encoding: "base64", md5Checksum: "", modifiedTime: "", cachedAt: 1 });
  }
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const serialized = init.body as string;
    assert.ok(Buffer.byteLength(serialized) < 32 * 1024 * 1024);
    const body = JSON.parse(serialized);
    requests++;
    let chunk;
    if (requests === 1) {
      assert.ok(body.messages[0].attachments?.length);
      chunk = { type: "requires_action", interactionId: "round-one", pendingToolCalls: ["parallel-a", "parallel-b"].map(fileId =>
        ({ id: fileId, name: "read_drive_file", args: { fileId } })) };
    } else if (requests === 2) {
      assert.equal(body.currentInteractionId, "round-one");
      assert.equal(body.messages[0].attachments, undefined);
      assert.equal(body.toolResults[0].result.__mediaData.base64.length, content.length);
      assert.match(body.toolResults[1].result.error, /fewer pages/);
      chunk = { type: "requires_action", interactionId: "round-two", pendingToolCalls: [
        { id: "retry-b", name: "read_drive_file", args: { fileId: "parallel-b", startPage: 1, endPage: 1 } },
      ] };
    } else {
      assert.equal(body.currentInteractionId, "round-two");
      assert.equal(body.toolResults[0].result.__mediaData.fileName, "parallel-b (pages 1-1 of 1).pdf");
      chunk = { type: "done", interactionId: "round-three" };
    }
    return new Response(`data: ${JSON.stringify(chunk)}\n\n`);
  });
  const chunks = [];
  for await (const chunk of executeInteractionsChat({
    model: "gemini-3.8-flash", canUseProxy: true, driveToolMode: "readOnly", mcpServerIds: [],
    messages: [{ role: "user", timestamp: 0, content: "Translate both introductions", attachments: [{ name: "diagram.png", type: "image", mimeType: "image/png", data: "AA==" }] }],
  })) chunks.push(chunk);
  assert.equal(requests, 3);
  assert.equal(chunks.at(-1)?.interactionId, "round-three");
  assert.match(chunks.find(chunk => chunk.toolResult?.toolCallId === "parallel-b")?.toolResult?.result.error, /fewer pages/);
});

test("OpenAI tool continuations carry the requested prose and a scanned page as model input", async (t) => {
  const { openAIChatWithToolsStream } = await import("~/services/openai-chat");
  const { DRIVE_TOOL_DEFINITIONS } = await import("~/services/drive-tool-definitions");
  const { pdfPagesForReading } = await import("~/services/pdf-tool-pages");
  const { readPdfToolTextOnServer, withPdfPagesOnServer } = await import("~/services/pdf-text.server");
  const doc = await PDFDocument.create();
  for (let n = 1; n <= 36; n++) {
    const page = doc.addPage();
    if (n === 25) page.drawRectangle({ x: 50, y: 100, width: 200, height: 30 });
    else page.drawText(n === 23 ? "Introduction" : `Body of page ${n}`);
  }
  const bytes = await doc.save();
  const fileId = "open-drive-pdf";
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/openai/responses");
    const body = JSON.parse(String(init.body));
    const index = requests++;
    if (index === 0) {
      assert.ok(body.tools[0].parameters.properties.pdfFormat.enum.includes("image"));
    } else {
      const outputs = body.input.filter((item: { type: string }) => item.type === "function_call_output");
      const result = JSON.parse(outputs.at(-1).output);
      if (index === 1) {
        assert.match(result.content, /\[Page 23\]\nIntroduction/);
        assert.match(result.content, /\[Page 24\]\nBody of page 24/);
        assert.match(result.content, /\[Page 25\].*\n\[Read this page from the supplied image/);
        assert.equal(result.nextPage, 26);
        assert.equal(result.requestedEndPage, 36);
        const image = body.input.at(-1).content[0];
        assert.equal(image.type, "input_image");
        assert.match(image.image_url, /^data:image\/jpeg;base64,\/9j\//);
      } else {
        assert.match(result.content, /^\[Page 26\]\nBody of page 26/);
        assert.match(result.content, /\[Page 36\]\nBody of page 36$/);
        assert.ok(!result.content.includes("Body of page 22"));
        assert.equal(result.nextPage, undefined);
      }
    }
    const output = index < 2 ? [{ type: "function_call", call_id: `read-${index}`, name: "read_drive_file",
      arguments: JSON.stringify({ fileId, startPage: index ? 26 : 23, endPage: 36, pdfFormat: "text" }),
    }] : [];
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: { output } })}\n\n`);
  });
  const chunks = await Array.fromAsync(openAIChatWithToolsStream("gpt-6.2-sol", [{
    role: "user", timestamp: 0, content: "Introductionの節を翻訳して",
  }], DRIVE_TOOL_DEFINITIONS.slice(0, 1), undefined, async (_, args) => {
    assert.equal(args.pdfFormat, "text");
    // Even when no native excerpt would fit, prose and scans remain readable.
    return pdfPagesForReading(bytes, "book.pdf", { start: Number(args.startPage), end: Number(args.endPage) }, 1, readPdfToolTextOnServer, withPdfPagesOnServer, args.pdfFormat as "text");
  }));
  assert.ok(!chunks.some(chunk => chunk.type === "error"), JSON.stringify(chunks.filter(chunk => chunk.type === "error")));
  assert.equal(requests, 3);
  assert.equal(chunks.at(-1)?.type, "done");
});
