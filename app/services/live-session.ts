import { activeSettingsProvider } from "~/utils/provider-default-models";
import type { UserSettings } from "~/types/settings";
import type { LiveFileAccess, LiveToolCall } from "./live-tool-definitions";

export type LiveProvider = "gemini" | "openai";
export type LiveState = "idle" | "connecting" | "connected";
export interface LiveTranscript { id: string; role: "user" | "assistant"; text: string }
export interface LiveOptions extends LiveFileAccess {
  model: string;
  voice: string;
  instructions: string;
  language: "ja" | "en";
  webSearch?: boolean;
  microphoneId?: string;
  thinkingLevel?: "LOW" | "MEDIUM" | "HIGH";
}
export interface LiveCallbacks {
  audio: HTMLAudioElement;
  onState: (state: LiveState) => void;
  onTranscript: (transcript: LiveTranscript[]) => void;
  onSearchSuggestions?: (html: string) => void;
  onError: (message: string) => void;
  onToolCall?: (call: LiveToolCall, signal: AbortSignal) => Promise<unknown>;
}
export interface LiveSession {
  start(options: LiveOptions): Promise<void>;
  stop(): void;
  mute(muted: boolean): void;
}

/** Only personal API keys can start Live. The chat provider just sets the default. */
export function getLiveProviders(settings: UserSettings, project: unknown = null, hasGeminiKey = false): LiveProvider[] {
  if (project) return [];
  const providers: LiveProvider[] = [];
  if (hasGeminiKey || settings.encryptedApiKey) providers.push("gemini");
  if (settings.openai?.encryptedApiKey) providers.push("openai");
  return activeSettingsProvider(settings) === "openai" ? providers.reverse() : providers;
}
