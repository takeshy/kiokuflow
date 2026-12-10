import { isDriveToolMediaResult } from "./gemini-content-builders";
import { mcpImagesForCall } from "~/services/mcp-media";
/**
 * Gemini Interactions API wrapper (server-only).
 *
 * Provides a streaming proxy for the Interactions API, translating
 * Interactions SSE events into the same StreamChunk format used by
 * gemini-chat-core.ts so the client can consume them identically.
 *
 * Reference implementation: obsidian-gemini-helper/src/core/gemini.ts
 */

import {
  GoogleGenAI,
  type Interactions,
} from "@google/genai";
import type { Message, StreamChunk, StreamChunkUsage, ToolCall, Attachment, WebSearchSource } from "~/types/chat";
import type { ToolDefinition, ToolPropertyDefinition, ModelType, GeminiReasoningEffort } from "~/types/settings";
import { GEMINI_4_NEON, resolveGeminiThinkingLevel, supportsWebSearch } from "~/types/settings";
import { estimateNeonTokenCost } from "./ai/models";
import { formatFileSearchSource, MODEL_PRICING, SEARCH_GROUNDING_COST } from "./gemini-chat-core";


function collectWebSources(value: unknown, sources: WebSearchSource[]): void {
  if (typeof value === "string") {
    const anchorPattern = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    for (const match of value.matchAll(anchorPattern)) {
      const url = match[1].replace(/&amp;/g, "&");
      const title = match[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() || url;
      if (/^https?:\/\//i.test(url) && !sources.some((source) => source.url === url)) sources.push({ title, url });
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectWebSources(item, sources);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const url = [record.url, record.uri, record.link].find((candidate) => typeof candidate === "string");
  if (typeof url === "string" && /^https?:\/\//i.test(url) && !sources.some((source) => source.url === url)) {
    const title = [record.title, record.name].find((candidate) => typeof candidate === "string");
    sources.push({ title: typeof title === "string" ? title : url, url });
  }
  for (const nested of Object.values(record)) {
    if (nested && typeof nested === "object") collectWebSources(nested, sources);
  }
}



// ---------------------------------------------------------------------------
// RAG pre-retrieval via generateContent API
// ---------------------------------------------------------------------------

export interface RagContext {
  source: string;
  text: string;
}

// ---------------------------------------------------------------------------
// Tool conversion — Interactions API format
// ---------------------------------------------------------------------------

function toJsonSchema(params: ToolDefinition["parameters"]): Record<string, unknown> {
  const convertProp = (p: ToolPropertyDefinition): Record<string, unknown> => {
    const s: Record<string, unknown> = { type: p.type, description: p.description };
    if (p.enum) s.enum = p.enum;
    if (p.type === "array" && p.items) {
      const items = p.items as ToolPropertyDefinition | { type: string; properties?: Record<string, ToolPropertyDefinition>; required?: string[] };
      if (items.type === "object" && items.properties) {
        const nested: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(items.properties)) nested[k] = convertProp(v);
        s.items = { type: "object", properties: nested, required: items.required };
      } else {
        s.items = { type: items.type };
      }
    }
    if (p.type === "object" && p.properties) {
      const nested: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p.properties)) nested[k] = convertProp(v);
      s.properties = nested;
      if (p.required && p.required.length > 0) s.required = p.required;
    }
    return s;
  };

  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params.properties)) {
    properties[key] = convertProp(value);
  }
  return { type: "object", properties, required: params.required };
}

/**
 * Convert kiokuflow ToolDefinition[] + search flags into Interactions API Tool_2[].
 * Function tools, File Search, and Google Search are represented as native
 * Interactions API tools.
 */
export function buildInteractionsTools(
  tools: ToolDefinition[],
  webSearchEnabled?: boolean,
  model?: ModelType,
  ragStoreIds?: string[],
  _ragTopK?: number,
): Interactions.Tool[] {
  const result: Interactions.Tool[] = [];
  const effectiveWebSearch = webSearchEnabled && (!model || supportsWebSearch(model));
  // The Interactions API currently rejects the tool_config required to mix a
  // server-side built-in tool with client-executed function tools. Keep Google
  // Search exclusive, matching the Vertex generateContent path, instead of
  // sending an unsupported tool_config and failing the whole request.
  const includeFunctionTools = !effectiveWebSearch;

  if (includeFunctionTools) {
    for (const tool of tools) {
      result.push({
        type: "function" as const,
        name: tool.name,
        description: tool.description,
        parameters: toJsonSchema(tool.parameters),
      } as Interactions.Tool);
    }
  }

  if (ragStoreIds?.length) throw new Error("Load authenticated Firestore RAG context before building model tools.");

  if (effectiveWebSearch) {
    result.push({
      type: "google_search" as const,
    } as Interactions.Tool);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Input builders
// ---------------------------------------------------------------------------

function buildSingleMessageContent(msg: Message): Interactions.Content[] {
  if (!msg.attachments || msg.attachments.length === 0) {
    return [{ type: "text" as const, text: msg.content || "" } as Interactions.Content];
  }

  const contents: Interactions.Content[] = [];
  for (const attachment of msg.attachments) {
    switch (attachment.type) {
      case "image":
        contents.push({ type: "image" as const, data: attachment.data, mime_type: attachment.mimeType } as Interactions.Content);
        break;
      case "audio":
        contents.push({ type: "audio" as const, data: attachment.data, mime_type: attachment.mimeType } as Interactions.Content);
        break;
      case "video":
        contents.push({ type: "video" as const, data: attachment.data, mime_type: attachment.mimeType } as Interactions.Content);
        break;
      case "pdf":
        contents.push({ type: "document" as const, data: attachment.data, mime_type: attachment.mimeType } as Interactions.Content);
        break;
      default:
        if (attachment.data) {
          try {
            const decoded = Buffer.from(attachment.data, "base64").toString("utf8");
            contents.push({ type: "text" as const, text: `[File: ${attachment.name}]\n${decoded}` } as Interactions.Content);
          } catch {
            contents.push({ type: "text" as const, text: `[File: ${attachment.name}]` } as Interactions.Content);
          }
        }
        break;
    }
  }
  if (msg.content) {
    contents.push({ type: "text" as const, text: msg.content } as Interactions.Content);
  }
  return contents;
}

function stringifyForHistory(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function buildHistoryMessageText(msg: Message): string {
  const role = msg.role === "user" ? "User" : "Assistant";
  const lines: string[] = [];

  if (msg.content) {
    lines.push(`${role}: ${msg.content}`);
  } else {
    lines.push(`${role}:`);
  }

  if (msg.attachments && msg.attachments.length > 0) {
    lines.push("Attachments:");
    for (const attachment of msg.attachments) {
      lines.push(`- ${attachment.name} (${attachment.type}, ${attachment.mimeType})`);
    }
  }

  if (msg.toolCalls && msg.toolCalls.length > 0) {
    lines.push("Tool calls:");
    for (const toolCall of msg.toolCalls) {
      lines.push(`- ${toolCall.name}: ${stringifyForHistory(toolCall.args)}`);
    }
  }

  if (msg.toolResults && msg.toolResults.length > 0) {
    lines.push("Tool results:");
    for (const toolResult of msg.toolResults) {
      lines.push(`- ${toolResult.toolCallId}: ${stringifyForHistory(toolResult.result)}`);
    }
  }

  if (msg.ragSources && msg.ragSources.length > 0) {
    lines.push(`Sources: ${msg.ragSources.join(", ")}`);
  }

  if (msg.thinking) {
    lines.push(`Thinking summary: ${msg.thinking}`);
  }

  return lines.join("\n");
}

/**
 * Build Interactions API input from messages using the step_list schema.
 * When previousInteractionId is present, sends only the last message (server knows history).
 * When absent, replays conversation history as a text prefix in a single user_input step.
 */
export function buildInteractionInput(
  messages: Message[],
  previousInteractionId?: string,
): Interactions.Step[] {
  const lastMessage = messages[messages.length - 1];
  if (!lastMessage) return [];

  // Chaining: server already has context via previous_interaction_id
  if (previousInteractionId) {
    return [{
      type: "user_input" as const,
      content: buildSingleMessageContent(lastMessage),
    } as Interactions.Step];
  }

  // No chaining: replay history
  const historyMessages = messages.slice(0, -1);
  if (historyMessages.length === 0) {
    return [{
      type: "user_input" as const,
      content: buildSingleMessageContent(lastMessage),
    } as Interactions.Step];
  }

  const contents: Interactions.Content[] = [{ type: "text", text: "[Previous conversation]\n" }];
  for (const message of historyMessages) {
    contents.push({ type: "text", text: buildHistoryMessageText(message) + "\n" });
    if (message.attachments?.length) {
      contents.push(...buildSingleMessageContent({ ...message, content: "" }));
    }
  }
  contents.push({ type: "text", text: "\n[Current message]\n" }, ...buildSingleMessageContent(lastMessage));
  return [{ type: "user_input", content: contents } as Interactions.Step];
}

// ---------------------------------------------------------------------------
// Generation config
// ---------------------------------------------------------------------------

export function buildGenerationConfig(
  model: ModelType,
  reasoningEffort: GeminiReasoningEffort = "default",
): Interactions.GenerationConfig | undefined {
  const thinkingLevel = resolveGeminiThinkingLevel(model, reasoningEffort);
  if (!thinkingLevel) return undefined;

  return {
    thinking_level: thinkingLevel,
    thinking_summaries: "auto",
  };
}

// ---------------------------------------------------------------------------
// Tool result input builder
// ---------------------------------------------------------------------------

export interface ToolResultInput {
  callId: string;
  name: string;
  result: unknown;
}

/**
 * Strip empty arrays/objects and null/undefined from tool results
 * to avoid Gemini API "empty value" errors in function_response.
 */
function sanitizeToolResult(val: unknown): unknown {
  if (val === null || val === undefined) return "(empty)";
  if (Array.isArray(val)) {
    if (val.length === 0) return "(empty list)";
    return val.map(sanitizeToolResult);
  }
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue;
      if (Array.isArray(v) && v.length === 0) continue;
      cleaned[k] = sanitizeToolResult(v);
    }
    return Object.keys(cleaned).length > 0 ? cleaned : "(empty)";
  }
  return val;
}

function serializeToolResult(value: unknown): string {
  const sanitized = sanitizeToolResult(value);
  if (typeof sanitized === "string") return sanitized || "null";
  try {
    return JSON.stringify(sanitized) || "null";
  } catch {
    return "null";
  }
}

export function buildToolResultInput(toolResults: ToolResultInput[]): Interactions.Step[] {
  return toolResults.map((tr) => {
    if (isDriveToolMediaResult(tr.result) && tr.result.__mediaData.mimeType === "application/pdf") {
      const { fileName, base64 } = tr.result.__mediaData;
      return {
        type: "function_result", call_id: tr.callId, name: tr.name,
        result: [
          { type: "text", text: fileName },
          { type: "document", mime_type: "application/pdf", data: base64 },
        ],
      } satisfies Interactions.FunctionResultStep;
    }
    const media = mcpImagesForCall(tr.name, tr.result);
    return {
      type: "function_result" as const,
      call_id: tr.callId,
      name: tr.name,
      result: media ? [
        { type: "text", text: serializeToolResult(media.textResult) },
        ...media.mcpImages.map(image => ({ type: "image", data: image.data, mime_type: image.mimeType })),
      ] : serializeToolResult(tr.result),
    } as Interactions.Step;
  });
}

// ---------------------------------------------------------------------------
// Usage extraction
// ---------------------------------------------------------------------------

interface InteractionsUsage {
  total_input_tokens?: number;
  total_cached_tokens?: number;
  total_output_tokens?: number;
  total_tokens?: number;
  total_thought_tokens?: number;
}

function extractUsage(usage: InteractionsUsage | undefined, model?: string): StreamChunkUsage | undefined {
  if (!usage) return undefined;
  const inputTokens = usage.total_input_tokens ?? 0;
  const outputTokens = usage.total_output_tokens ?? 0;
  const thinkingTokens = usage.total_thought_tokens ?? 0;
  const totalTokens = usage.total_tokens ?? (inputTokens + outputTokens);
  const pricing = model ? MODEL_PRICING[model] : undefined;
  const inputCost = pricing ? inputTokens * pricing.input : undefined;
  const outputCost = pricing ? outputTokens * pricing.output : undefined;
  const totalCost = model === GEMINI_4_NEON
    ? estimateNeonTokenCost(inputTokens, usage.total_cached_tokens ?? 0, outputTokens + thinkingTokens)
    : inputCost !== undefined && outputCost !== undefined ? inputCost + outputCost : undefined;

  return {
    inputTokens: inputTokens || undefined,
    outputTokens: outputTokens || undefined,
    thinkingTokens: thinkingTokens > 0 ? thinkingTokens : undefined,
    totalTokens: totalTokens || undefined,
    totalCost,
  };
}

// ---------------------------------------------------------------------------
// Stream interaction — single round
// ---------------------------------------------------------------------------

export interface StreamInteractionParams {
  apiKey: string;
  model: ModelType;
  input: Interactions.Step[];
  systemPrompt?: string;
  tools?: Interactions.Tool[];
  previousInteractionId?: string;
  generationConfig?: Interactions.GenerationConfig;
  webSearchEnabled?: boolean;
  // RAG pre-retrieval params (only on initial round, not resume)
  ragStoreIds?: string[];
  ragTopK?: number;
  ragUserMessage?: string;
  ragAttachments?: Attachment[];
}

/**
 * Stream a single Interactions API round.
 * Yields StreamChunk events. When the interaction requires tool action,
 * yields a `requires_action` chunk with the pending tool calls and interactionId.
 */
export async function* streamInteraction(
  params: StreamInteractionParams,
): AsyncGenerator<StreamChunk> {
  const ai = new GoogleGenAI({ apiKey: params.apiKey });

  let ragEmitted = false;

  const createParams: Interactions.InteractionCreateParams.CreateModelInteractionParamsStreaming = {
    model: params.model,
    input: params.input,
    stream: true,
    store: true,
    system_instruction: params.systemPrompt || undefined,
    tools: params.tools?.length ? params.tools : undefined,
    previous_interaction_id: params.previousInteractionId || undefined,
    generation_config: params.generationConfig,
  };

  let currentInteractionId: string | undefined;
  const functionCallsToProcess: ToolCall[] = [];
  const functionCallByIndex = new Map<number, { id: string; name: string; args: Record<string, unknown> }>();
  const argumentsBufferByIndex = new Map<number, string>();
  const accumulatedSources: string[] = [];
  const webSearchSources: WebSearchSource[] = [];
  let fileSearchUsed = false;
  let webSearchEmitted = false;
  let finalUsage: StreamChunkUsage | undefined;
  let awaitingContinuation = false;

  try {
    const stream = await ai.interactions.create(createParams);

    for await (const event of stream) {
      const eventType = (event as { event_type?: string }).event_type;
      if (params.ragStoreIds && params.ragStoreIds.length > 0) {
        const stepType = (event as { step?: { type?: string }; delta?: { type?: string } }).step?.type
          ?? (event as { delta?: { type?: string } }).delta?.type;
        console.info("[RAG debug][interactions stream] event", { eventType, stepType });
      }

      switch (eventType) {
        case "interaction.created": {
          const interaction = (event as { interaction?: { id?: string } }).interaction;
          currentInteractionId = interaction?.id;
          break;
        }

        case "step.start": {
          const step = (event as { step?: { type?: string } }).step;
          const index = (event as { index?: number }).index ?? 0;
          if (step?.type === "function_call") {
            const fc = step as { id: string; name: string; arguments: Record<string, unknown> };
            functionCallByIndex.set(index, {
              id: fc.id,
              name: fc.name,
              args: fc.arguments ?? {},
            });
          } else if (step?.type === "google_search_call") {
            if (!webSearchEmitted) {
              webSearchEmitted = true;
              yield { type: "web_search_used", ragSources: [] };
            }
          } else if (step?.type === "file_search_call") {
            fileSearchUsed = true;
            if (!ragEmitted) {
              ragEmitted = true;
              yield { type: "rag_used", ragSources: [] };
            }
          }
          break;
        }

        case "step.delta": {
          const delta = (event as { delta?: Record<string, unknown> }).delta;
          const index = (event as { index?: number }).index ?? 0;
          if (!delta) break;

          switch (delta.type) {
            case "text":
              if ("text" in delta && delta.text) {
                yield { type: "text", content: delta.text as string };
              }
              break;

            case "thought_summary":
              if ("content" in delta && delta.content) {
                const thought = delta.content as { text?: string };
                if (thought.text) {
                  yield { type: "thinking", content: thought.text };
                }
              }
              break;

            case "text_annotation_delta": {
              const annotations = Array.isArray(delta.annotations)
                ? delta.annotations as Array<{
                    type?: string;
                    file_name?: string;
                    source?: string;
                    document_uri?: string;
                    page_number?: number;
                    media_id?: string;
                    custom_metadata?: Record<string, unknown> | Array<{
                      key?: string;
                      stringValue?: string;
                      string_value?: string;
                      numericValue?: number;
                      numeric_value?: number;
                    }>;
                  }>
                : [];
              let sourceAdded = false;
              for (const annotation of annotations) {
                if (annotation.type !== "file_citation") continue;
                fileSearchUsed = true;
                const customMetadata = Array.isArray(annotation.custom_metadata)
                  ? annotation.custom_metadata
                  : Object.entries(annotation.custom_metadata ?? {}).map(([key, value]) => ({
                      key,
                      stringValue: typeof value === "string" ? value : JSON.stringify(value),
                    }));
                const source = formatFileSearchSource({
                  file_name: annotation.file_name,
                  title: annotation.source,
                  uri: annotation.document_uri,
                  page_number: annotation.page_number,
                  media_id: annotation.media_id,
                  customMetadata,
                });
                if (source && !accumulatedSources.includes(source)) {
                  accumulatedSources.push(source);
                  sourceAdded = true;
                }
              }
              if (sourceAdded) {
                ragEmitted = true;
                yield { type: "rag_used", ragSources: [...accumulatedSources] };
              }
              break;
            }

            case "arguments_delta":
              if ("arguments" in delta && delta.arguments) {
                const existing = argumentsBufferByIndex.get(index) ?? "";
                argumentsBufferByIndex.set(index, existing + (delta.arguments as string));
              }
              break;

            case "file_search_result":
              fileSearchUsed = true;
              if ("result" in delta && Array.isArray(delta.result)) {
                for (const r of delta.result as Array<{
                  title?: string;
                  fileName?: string;
                  file_name?: string;
                  uri?: string;
                  pageNumber?: number;
                  page_number?: number;
                  mediaId?: string;
                  media_id?: string;
                  customMetadata?: Array<{ key?: string; stringValue?: string; string_value?: string; numericValue?: number; numeric_value?: number }>;
                  custom_metadata?: Array<{ key?: string; stringValue?: string; string_value?: string; numericValue?: number; numeric_value?: number }>;
                }>) {
                  const source = formatFileSearchSource({
                    title: r.title,
                    fileName: r.fileName,
                    file_name: r.file_name,
                    uri: r.uri,
                    pageNumber: r.pageNumber,
                    page_number: r.page_number,
                    mediaId: r.mediaId,
                    media_id: r.media_id,
                    customMetadata: r.customMetadata ?? r.custom_metadata,
                  });
                  if (source && !accumulatedSources.includes(source)) {
                    accumulatedSources.push(source);
                  }
                }
              }
              ragEmitted = true;
              yield { type: "rag_used", ragSources: [...accumulatedSources] };
              break;

            case "google_search_result":
              collectWebSources(delta, webSearchSources);
              if (!webSearchEmitted) {
                webSearchEmitted = true;
                yield { type: "web_search_used", ragSources: [] };
              }
              break;
          }
          break;
        }

        case "interaction.completed": {
          const interaction = (event as { interaction?: { status?: string; usage?: InteractionsUsage } }).interaction;
          const usage = extractUsage(interaction?.usage, params.model);
          if (usage) {
            finalUsage = finalUsage ? {
              inputTokens: (finalUsage.inputTokens ?? 0) + (usage.inputTokens ?? 0),
              outputTokens: (finalUsage.outputTokens ?? 0) + (usage.outputTokens ?? 0),
              thinkingTokens: (finalUsage.thinkingTokens ?? 0) + (usage.thinkingTokens ?? 0),
              totalTokens: (finalUsage.totalTokens ?? 0) + (usage.totalTokens ?? 0),
              totalCost: usage.totalCost === undefined ? undefined : (finalUsage.totalCost ?? 0) + usage.totalCost,
            } : usage;
          }

          const status = interaction?.status;
          // The SDK streams a separate completion event for each continued segment.
          awaitingContinuation = status === "requires_continuation";
          if (awaitingContinuation) break;
          if (status === "failed") {
            yield { type: "error", error: "Response failed (possibly blocked by safety filters)" };
            return;
          }
          if (status && status !== "completed" && status !== "requires_action") {
            yield { type: "error", error: `Response ${status}` };
            return;
          }
          break;
        }

        case "error": {
          const errMsg = ((event as { error?: { message?: string } }).error?.message) ?? "Unknown interaction error";
          yield { type: "error", error: errMsg };
          return;
        }
      }
    }

    if (awaitingContinuation) {
      yield { type: "error", error: "The response ended before Gemini could continue generating." };
      return;
    }

    if (finalUsage && params.webSearchEnabled && webSearchEmitted && SEARCH_GROUNDING_COST[params.model] !== undefined) {
      finalUsage.totalCost = (finalUsage.totalCost ?? 0) + SEARCH_GROUNDING_COST[params.model];
    }

    // Merge streamed arguments into function calls
    for (const [index, argsStr] of argumentsBufferByIndex) {
      const fc = functionCallByIndex.get(index);
      if (fc && argsStr) {
        try {
          fc.args = JSON.parse(argsStr);
        } catch {
          // keep original args from step.start
        }
      }
    }
    for (const [, fc] of functionCallByIndex) {
      functionCallsToProcess.push({ id: fc.id, name: fc.name, args: fc.args });
    }

    // Emit RAG usage even when File Search returned no matching sources.
    if (fileSearchUsed && !ragEmitted) {
      ragEmitted = true;
      yield { type: "rag_used", ragSources: accumulatedSources };
    }

    // Emit function calls or done
    if (functionCallsToProcess.length > 0) {
      yield {
        type: "requires_action",
        interactionId: currentInteractionId,
        pendingToolCalls: functionCallsToProcess,
        usage: finalUsage,
        webSearchSources: webSearchSources.length > 0 ? webSearchSources : undefined,
      };
    } else {
      yield {
        type: "done",
        interactionId: currentInteractionId,
        usage: finalUsage,
        webSearchSources: webSearchSources.length > 0 ? webSearchSources : undefined,
      };
    }
  } catch (error) {
    yield {
      type: "error",
      error: error instanceof Error ? error.message : "Interactions API call failed",
    };
  }
}
