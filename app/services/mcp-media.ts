import type { Part } from "@google/genai";
import type { GeneratedImage, StreamChunk } from "~/types/chat";
import type { McpAppResult } from "~/types/settings";

export function inlineMcpImages(result: McpAppResult): GeneratedImage[] {
  if (result.isError) return [];
  return result.content.flatMap(({ type, data, mimeType }) =>
    type === "image" && typeof data === "string" && data && mimeType?.startsWith("image/") ? [{ data, mimeType }] : []);
}

export interface McpImageResult {
  mcpImages: GeneratedImage[];
  textResult: unknown;
}

export function mcpImagesForCall(name: string, value: unknown): McpImageResult | undefined {
  if (!name.startsWith("mcp_") || !value || typeof value !== "object" || !("textResult" in value) || !("mcpImages" in value)) return;
  const images = value.mcpImages;
  if (Array.isArray(images) && images.length && images.every(image =>
    image && typeof image.data === "string" && typeof image.mimeType === "string" && image.mimeType.startsWith("image/"))) {
    return { textResult: value.textResult, mcpImages: images };
  }
}

export function* mcpImageChunks(media?: McpImageResult): Generator<StreamChunk> {
  for (const image of media?.mcpImages ?? []) yield { type: "image_generated", generatedImage: image };
}

export function geminiMcpResponse(name: string, id: string, media: McpImageResult): Part {
  return { functionResponse: { name, id, response: { result: media.textResult },
    parts: media.mcpImages.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data } })) } };
}

export function openAiMcpImages(images: GeneratedImage[]) {
  return images.map(image => ({ type: "image_url", image_url: { url: "data:" + image.mimeType + ";base64," + image.data } }));
}
