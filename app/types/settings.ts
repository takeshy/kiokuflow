// Settings type definitions - ported from obsidian-gemini-helper

// OAuth configuration for MCP servers
export interface OAuthConfig {
  clientId: string;
  authorizationUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** RFC 8707 resource indicator discovered from RFC 9728 metadata. */
  resource?: string;
  clientSecret?: string;
}

// OAuth tokens for MCP servers
export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType?: string;
}

// MCP (Model Context Protocol) server configuration
export interface McpServerConfig {
  autoApprove?: boolean;
  allowedTools?: string[];
  id?: string;
  name: string;
  url: string;
  headers?: Record<string, string>;
  tools?: McpToolInfo[];
  oauth?: OAuthConfig;
  oauthTokens?: OAuthTokens;
  /** Package ownership for servers imported from an Agent Plugin. */
  agentPlugin?: {
    pluginName: string;
    serverName: string;
  };
}

export function sanitizeMcpIdentifier(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");
}

function hashString(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function deriveMcpServerId(
  server: Pick<McpServerConfig, "id" | "name" | "url">,
  fallbackIndex = 0
): string {
  const preferred = sanitizeMcpIdentifier(server.id || "");
  if (preferred) return preferred;

  const base = sanitizeMcpIdentifier(server.name || "server") || "server";
  const hash = hashString(`${server.url || ""}|${server.name || ""}|${fallbackIndex}`);
  return `mcp_${base}_${hash}`;
}

export function normalizeMcpServers(servers: McpServerConfig[]): McpServerConfig[] {
  const used = new Set<string>();
  return servers.map((server, index) => {
    const baseId = deriveMcpServerId(server, index);
    let id = baseId;
    let suffix = 2;
    while (used.has(id)) {
      id = `${baseId}_${suffix++}`;
    }
    used.add(id);
    if (server.id === id) return server;
    return { ...server, id };
  });
}

/** Exclude MCP servers owned by disabled, removed, or not-yet-tested Agent Plugins. */
export function getEnabledMcpServers(
  settings: Pick<UserSettings, "mcpServers" | "agentPlugins">
): McpServerConfig[] {
  const enabledPlugins = new Set(
    (settings.agentPlugins || [])
      .filter((plugin) => plugin.enabled)
      .map((plugin) => plugin.name)
  );
  return (settings.mcpServers || []).filter(
    (server) => !server.agentPlugin || (
      enabledPlugins.has(server.agentPlugin.pluginName) && Array.isArray(server.tools)
    )
  );
}

export function normalizeSelectedMcpServerIds(
  selected: string[] | null | undefined,
  servers: McpServerConfig[]
): string[] {
  if (!selected || selected.length === 0) return [];
  const byId = new Map<string, string>();
  const byNameCounts = new Map<string, number>();
  const byNameUniqueId = new Map<string, string>();

  for (const server of normalizeMcpServers(servers)) {
    if (!server.id) continue;
    byId.set(server.id, server.id);
    byNameCounts.set(server.name, (byNameCounts.get(server.name) || 0) + 1);
    byNameUniqueId.set(server.name, server.id);
  }

  const resolved: string[] = [];
  for (const value of selected) {
    const uniqueNameId =
      byNameCounts.get(value) === 1 ? byNameUniqueId.get(value) : undefined;
    const id = byId.get(value) || uniqueNameId;
    if (id && !resolved.includes(id)) {
      resolved.push(id);
    }
  }
  return resolved;
}

// MCP tool information (from server)
export interface McpToolInfo {
  annotations?: { applicationOnlyHint?: boolean; readOnlyHint?: boolean; destructiveHint?: boolean };
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  _meta?: {
    ui?: {
      resourceUri: string;
    };
    "ui/resourceUri"?: string;
  };
}

// MCP Apps types
export interface McpAppContent {
  type: string;
  uri?: string;
  name?: string;
  text?: string;
  data?: string;
  mimeType?: string;
  resource?: {
    blob?: string;
    uri: string;
    mimeType?: string;
    text?: string;
  };
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface McpAppResult {
  content: McpAppContent[];
  isError?: boolean;
  /** Machine-readable tool output introduced by newer MCP revisions. */
  structuredContent?: JsonValue;
  _meta?: {
    ui?: {
      resourceUri: string;
    };
    "ui/resourceUri"?: string;
  };
}

export interface McpAppCsp {
  connectDomains?: string[];
  connect_domains?: string[];
  resourceDomains?: string[];
  resource_domains?: string[];
  frameDomains?: string[];
  frame_domains?: string[];
  baseUriDomains?: string[];
  base_uri_domains?: string[];
}

export interface McpAppUiResource {
  uri: string;
  mimeType: string;
  text?: string;
  blob?: string;
  _meta?: {
    ui?: {
      csp?: McpAppCsp;
    };
  };
}

// API Plan
export type ApiPlan = "paid" | "free";
export const GEMINI_REASONING_EFFORTS = ["default", "none", "minimal", "low", "medium", "high", "xhigh"] as const;
export type GeminiReasoningEffort = (typeof GEMINI_REASONING_EFFORTS)[number];
export const GEMINI_4_NEON = "gemini-4-neon";
const NEON_REASONING_EFFORTS = ["default", "low", "medium", "high", "xhigh"] as const;

// Drive Tool Mode
export type DriveToolMode = "all" | "noSearch" | "readOnly" | "none";

export interface DriveToolModeConstraint {
  forcedMode: DriveToolMode | null;
  defaultMode: DriveToolMode;
  locked: boolean;
  reasonKey?: string;
}

/** Returns true for Gemma 4 models (function calling supported, but not with Web Search). */
export function isGemma4(model: string): boolean {
  return model.toLowerCase().includes("gemma-4");
}

export function normalizeDeprecatedModelName(model: unknown): ModelType | null | undefined {
  if (model === null || model === undefined) return model;
  if (model === "gemini-3-pro-preview") return "gemini-3.1-pro-preview";
  if (model === "gemini-3.7-flash") return "gemini-3.8-flash";
  if (model === "gemini-3.6-flash") return "gemini-3.8-flash";
  if (model === "gemini-3.5-flash") return "gemini-3.8-flash";
  if (model === "gemini-3.1-flash-lite-preview" || model === "gemini-3.1-flash-lite") {
    return "gemini-3.5-flash-lite";
  }
  if (model === "gemini-2.5-flash-image") return "gemini-3.1-flash-image-preview";
  if (model === "gemma-3-27b-it") return "gemma-4-31b-it";
  if (
    model === "gemini-3-flash-preview" ||
    model === "gemini-2.5-flash-lite" ||
    model === "gemini-2.5-pro" ||
    model === "gemini-2.5-flash"
  ) {
    return DEFAULT_MODEL_PAID;
  }
  return model as ModelType;
}

export function supportsWebSearch(model: string): boolean {
  return !isGemma4(model) && !model.startsWith("opencodego:");
}

export function mustUseWebSearchOnly(_model: string): boolean {
  return false;
}

export function getDriveToolModeConstraint(
  model: string,
  ragSetting: string | null
): DriveToolModeConstraint {
  if (ragSetting === "__websearch__" && mustUseWebSearchOnly(model)) {
    return { forcedMode: "none", defaultMode: "none", locked: true, reasonKey: "chat.toolModeLockWebSearch" };
  }
  // Gemma 4 + Web Search: function calling disabled
  if (isGemma4(model) && ragSetting === "__websearch__") {
    return { forcedMode: "none", defaultMode: "none", locked: true, reasonKey: "chat.toolModeLockGemma4WebSearch" };
  }
  if (ragSetting && ragSetting !== "__websearch__") {
    // Gemini 3 models can combine File Search and custom function tools. Avoid
    // redundant lexical Drive searches by default, while leaving the mode
    // user-editable so read/write tools and optional Drive search stay usable.
    return { forcedMode: null, defaultMode: "noSearch", locked: false };
  }
  return { forcedMode: null, defaultMode: "all", locked: false };
}

// Language
export type Language = "en" | "ja";

export const SUPPORTED_LANGUAGES: { value: Language; label: string }[] = [
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
];

// Theme
export type Theme = "light" | "dark" | "system";

export const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

// Font Size
export type FontSize = 14 | 16 | 18 | 20;

export const FONT_SIZE_OPTIONS: { value: FontSize; label: string }[] = [
  { value: 14, label: "Small (14px)" },
  { value: 16, label: "Medium (16px)" },
  { value: 18, label: "Large (18px)" },
  { value: 20, label: "Extra Large (20px)" },
];

// Model types
export type ModelType =
  | `gpt-${string}`
  | `chatgpt-${string}`
  | `o${number}${string}`
  | `ft:${string}`
  | `openrouter:${string}`
  | `opencodego:${string}`
  | "gpt-6-astra"
  | "gpt-6.1-sol"
  | "gpt-6.1-terra"
  | "gpt-6-luna"
  | "gpt-5.5"
  | "gpt-5.5-pro"
  | "gpt-5.4"
  | "gpt-5.4-mini"
  | "gpt-5.4-nano"
  | "o3"
  | typeof GEMINI_4_NEON
  | "gemini-3.8-flash"
  | "gemini-3.1-pro-preview"
  | "gemini-3.1-pro-preview-customtools"
  | "gemini-3.5-flash-lite"
  | "gemini-3-pro-image-preview"
  | "gemini-3.1-flash-image-preview"
  | "gemma-4-31b-it"
  | "gemma-4-26b-a4b-it";

export interface ModelInfo {
  name: ModelType;
  displayName: string;
  description: string;
  isImageModel?: boolean;
}

// Official OpenAI model choices (Sol/Terra 6.1, Luna 6).
export const OPENAI_MODELS: ModelInfo[] = [
  "gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna",
  "gpt-5.5", "gpt-5.5-pro", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano", "o3",
].map((name) => ({ name: name as ModelType, displayName: `OpenAI · ${name}`, description: "OpenAI Responses API" }));

export function isOpenAIModel(model: string): boolean {
  return /^(?:gpt-|chatgpt-|o\d|ft:(?:gpt-|o\d))/i.test(model);
}

/** The catalogue API provides no capabilities; omit specialized non-chat families. */
export function isOpenAIChatModel(model: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) return false;
  const base = model.startsWith("ft:") ? model.slice(3).split(":")[0] : model;
  return /^(?:gpt-(?:[5-9]|4\.1|4o)|o[1-9]|chatgpt-)/i.test(base)
    && !/(?:audio|realtime|live|transcribe|tts|image|embedding|search-preview|deep-research)/i.test(base);
}

export interface OpenAIModelEntry { id: string; name: string; created?: number; ownedBy?: string }
export type SearchProvider = "tavily" | "brave";

export interface OpenAISettingsConfig {
  manualModels?: string[];
  encryptedApiKey: string;
  salt: string;
  availableModels?: OpenAIModelEntry[];
  enabledModels?: string[];
}

export function getConfiguredOpenAIModels(config?: OpenAISettingsConfig): ModelInfo[] {
  // Keep older settings usable until the user explicitly saves a model selection.
  if (!config?.enabledModels) return OPENAI_MODELS;
  return [...new Set(config.enabledModels)].filter(isOpenAIChatModel).map(id => ({
    name: id as ModelType,
    displayName: config.availableModels?.find(model => model.id === id)?.name || `OpenAI · ${id}`,
    description: "OpenAI Responses API",
  }));
}

export type CompatibleProvider = "openrouter" | "opencodego";
export interface CompatibleProviderSettings {
  manualModels?: string[];
  encryptedApiKey: string;
  salt: string;
  availableModels: { id: string; name: string }[];
  enabledModels: string[];
}
export const COMPATIBLE_PROVIDERS = {
  openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", keyUrl: "https://openrouter.ai/keys" },
  opencodego: { name: "OpenCode Go", baseUrl: "https://opencode.ai/zen/go/v1", keyUrl: "https://opencode.ai/auth" },
} as const;

export function parseCompatibleModel(model: string): { provider: CompatibleProvider; model: string } | null {
  const match = /^(openrouter|opencodego):([A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255})$/.exec(model);
  return match ? { provider: match[1] as CompatibleProvider, model: match[2] } : null;
}

export function isExternalChatModel(model: string): boolean {
  return isOpenAIModel(model) || !!parseCompatibleModel(model);
}

/** Select the provider key without ever falling back to another provider. */
export function getChatApiKey(model: string, keys: { geminiApiKey?: string; openaiApiKey?: string; compatibleApiKeys?: Partial<Record<CompatibleProvider, string>> }): string | undefined {
  const compatible = parseCompatibleModel(model);
  return compatible ? keys.compatibleApiKeys?.[compatible.provider] : isOpenAIModel(model) ? keys.openaiApiKey : keys.geminiApiKey;
}

/** Shared reasoning controls expose only efforts valid for the selected model. */
export function getReasoningEfforts(model: string): GeminiReasoningEffort[] {
  if (model === GEMINI_4_NEON) return [...NEON_REASONING_EFFORTS];
  if (parseCompatibleModel(model)) return ["default", "none", "low", "medium", "high"];
  if (isOpenAIModel(model)) {
    if (model.endsWith("-pro")) return ["default", "medium", "high"];
    if (model.includes("sol") || model.includes("astra") || /^o\d/.test(model)) return ["default", "low", "medium", "high"];
    return ["default", "none", "low", "medium", "high"];
  }
  return model.includes("pro")
    ? ["default", "none", "low", "medium", "high"]
    : ["default", "none", "minimal", "low", "medium", "high"];
}

export function resolveGeminiThinkingLevel(
  model: ModelType,
  requested: GeminiReasoningEffort | boolean,
): Exclude<GeminiReasoningEffort, "default" | "none"> | undefined {
  const modelLower = model.toLowerCase();
  const effort = typeof requested === "boolean" ? (requested ? "high" : "none") : requested;
  if (modelLower.includes("gemma") || effort === "default") return undefined;
  if (effort === "xhigh") return modelLower === GEMINI_4_NEON ? effort : undefined;
  if (effort === "none") return modelLower.includes("flash-lite") ? "minimal" : "low";
  if (effort === "minimal" && (modelLower === GEMINI_4_NEON || modelLower.includes("pro"))) return "low";
  return effort;
}

export const PAID_MODELS: ModelInfo[] = [
  {
    name: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    description: "Latest fast model with 1M context (recommended)",
  },
  {
    name: GEMINI_4_NEON,
    displayName: "Gemini 4 Neon",
    description: "Frontier reasoning model with 1M context",
  },
  {
    name: "gemini-3.1-pro-preview",
    displayName: "Gemini 3.1 Pro Preview",
    description: "Flagship model with 1M context. Highest quality, but older and slower than 3.8 Flash",
  },
  {
    name: "gemini-3.1-pro-preview-customtools",
    displayName: "Gemini 3.1 Pro Preview (Custom Tools)",
    description: "Optimized for agentic workflows with custom tools and bash",
  },
  {
    name: "gemini-3.5-flash-lite",
    displayName: "Gemini 3.5 Flash Lite",
    description: "Latest fast, low-cost model with 1M context",
  },
  {
    name: "gemini-3-pro-image-preview",
    displayName: "Gemini 3 Pro (Image)",
    description: "Pro quality image generation, up to 4K",
    isImageModel: true,
  },
  {
    name: "gemini-3.1-flash-image-preview",
    displayName: "Gemini 3.1 Flash (Image)",
    description: "Fast, low-cost image generation",
    isImageModel: true,
  },
  {
    name: "gemma-4-31b-it",
    displayName: "Gemma 4 31B",
    description: "Gemma 4 model with function calling and thinking",
  },
  {
    name: "gemma-4-26b-a4b-it",
    displayName: "Gemma 4 26B A4B (MoE)",
    description: "Gemma 4 MoE model with function calling and thinking",
  },
];

export const FREE_MODELS: ModelInfo[] = [
  {
    name: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    description: "Latest fast model with 1M context (recommended)",
  },
  {
    name: "gemini-3.5-flash-lite",
    displayName: "Gemini 3.5 Flash Lite",
    description: "Free tier latest lightweight model",
  },
  {
    name: "gemma-4-31b-it",
    displayName: "Gemma 4 31B",
    description: "Free tier Gemma 4 model with function calling and thinking",
  },
  {
    name: "gemma-4-26b-a4b-it",
    displayName: "Gemma 4 26B A4B (MoE)",
    description: "Free tier Gemma 4 MoE model with function calling and thinking",
  },
];

function mergeModelLists(lists: ModelInfo[][]): ModelInfo[] {
  const merged: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const model of list) {
      if (!seen.has(model.name)) {
        seen.add(model.name);
        merged.push(model);
      }
    }
  }
  return merged;
}

export const AVAILABLE_MODELS: ModelInfo[] = mergeModelLists([PAID_MODELS, FREE_MODELS, OPENAI_MODELS]);

export function getAvailableModels(plan: ApiPlan, includeOpenAI = false, providers?: UserSettings["compatibleProviders"], openai?: OpenAISettingsConfig): ModelInfo[] {
  const models = plan === "free" ? FREE_MODELS : PAID_MODELS;
  const compatible: ModelInfo[] = [];
  for (const provider of ["openrouter", "opencodego"] as const) {
    const config = providers?.[provider];
    if (!config?.encryptedApiKey) continue;
    for (const id of config.enabledModels) {
      const name = `${provider}:${id}`;
      if (!parseCompatibleModel(name)) continue;
      compatible.push({ name: name as ModelType, displayName: `${COMPATIBLE_PROVIDERS[provider].name} · ${config.availableModels.find(model => model.id === id)?.name || id}`, description: id });
    }
  }
  return [...models, ...(includeOpenAI ? getConfiguredOpenAIModels(openai) : []), ...compatible];
}

export function isModelAllowedForPlan(plan: ApiPlan, modelName: ModelType, includeOpenAI = false, providers?: UserSettings["compatibleProviders"], openai?: OpenAISettingsConfig): boolean {
  return getAvailableModels(plan, includeOpenAI, providers, openai).some((model) => model.name === modelName);
}

export function isImageGenerationModel(modelName: ModelType): boolean {
  const model = AVAILABLE_MODELS.find((m) => m.name === modelName);
  return model?.isImageModel ?? false;
}

// Default models by plan
export const DEFAULT_MODEL_FREE: ModelType = "gemma-4-31b-it";
export const DEFAULT_MODEL_PAID: ModelType = "gemini-3.8-flash";

export function getDefaultModelForPlan(plan: ApiPlan): ModelType {
  return plan === "paid" ? DEFAULT_MODEL_PAID : DEFAULT_MODEL_FREE;
}

// Encryption settings
export interface EncryptionSettings {
  enabled: boolean;
  encryptChatHistory: boolean;
  encryptWorkflowHistory: boolean;
  publicKey: string;
  encryptedPrivateKey: string;
  salt: string;
}

export interface EncryptionParams {
  publicKey: string;
  encryptedPrivateKey: string;
  salt: string;
}

export function getEncryptionParams(
  settings: UserSettings,
  type: "chat" | "workflow"
): EncryptionParams | undefined {
  const enc = settings.encryption;
  const enabled = type === "chat" ? enc.encryptChatHistory : enc.encryptWorkflowHistory;
  if (!enc.enabled || !enabled || !enc.publicKey || !enc.encryptedPrivateKey || !enc.salt) return undefined;
  return {
    publicKey: enc.publicKey,
    encryptedPrivateKey: enc.encryptedPrivateKey,
    salt: enc.salt,
  };
}

export const DEFAULT_ENCRYPTION_SETTINGS: EncryptionSettings = {
  enabled: false,
  encryptChatHistory: false,
  encryptWorkflowHistory: false,
  publicKey: "",
  encryptedPrivateKey: "",
  salt: "",
};

// Edit history settings
export interface EditHistorySettings {
  retention: {
    maxAgeInDays: number;
    maxEntriesPerFile: number;
  };
  diff: {
    contextLines: number;
  };
}

export const DEFAULT_EDIT_HISTORY_SETTINGS: EditHistorySettings = {
  retention: {
    maxAgeInDays: 30,
    maxEntriesPerFile: 100,
  },
  diff: {
    contextLines: 3,
  },
};

// RAG setting
export interface RagSetting {
  /** No selection means OFF; credentials alone never enable reranking. */
  rerankProvider?: "off" | "gemini" | "jev";
  hybridSearch?: boolean;
  /** Final result limit, independently configurable per index. */
  topK?: number;
  jevRagFilterEnabled?: boolean;
  searchUntilMatch?: boolean;
  storeId: string | null;
  storeIds: string[];
  storeName: string | null;
  embeddingModel?: string | null;
  embeddingProvider?: "gemini" | "openai";
  retiredIndexes?: string[];
  isExternal: boolean;
  targetFolders: string[];
  excludePatterns: string[];
  /** Firestore vector RAG (org projects): text chunking parameters. */
  chunkSize?: number;
  chunkOverlap?: number;
  files: Record<string, RagFileInfo>;
  lastFullSync: number | null;
}

export interface RagFileInfo {
  empty?: boolean;
  checksum: string;
  uploadedAt: number;
  fileId: string | null;
  status: "registered" | "pending";
}

export const DEFAULT_RAG_STORE_KEY = "gemihub";

export const DEFAULT_RAG_SETTING: RagSetting = {
  rerankProvider: "off",
  hybridSearch: true,
  topK: 5,
  jevRagFilterEnabled: true,
  searchUntilMatch: false,
  storeId: null,
  storeIds: [],
  storeName: null,
  embeddingModel: null,
  isExternal: false,
  targetFolders: [],
  excludePatterns: ["^temporaries/", "^workflows/"],
  files: {},
  lastFullSync: null,
};

// Tool definition for Function Calling
export interface ToolPropertyDefinition {
  type: string;
  description: string;
  enum?: string[];
  properties?: Record<string, ToolPropertyDefinition>;
  required?: string[];
  items?:
    | ToolPropertyDefinition
    | {
        type: string;
        properties?: Record<string, ToolPropertyDefinition>;
        required?: string[];
      };
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, ToolPropertyDefinition>;
    required?: string[];
  };
}

// Plugin configuration (stored in settings.json)
export interface PluginConfig {
  id: string;
  repo: string; // "owner/repo"
  version: string;
  enabled: boolean;
  source?: "local" | "github";
  /** Approved API permissions (from manifest.json, confirmed by user on install) */
  permissions?: string[];
}

/** Portable Agent Plugin installation stored in settings.json. */
export interface AgentPluginConfig {
  name: string;
  repo: string;
  version: string;
  sourceType: "release" | "branch";
  sourceRef: string;
  commitSha: string;
  enabled: boolean;
  /** Agent Skills that passed validation for this installed commit. */
  skillNames?: string[];
}

// Slash command for chat
export interface SlashCommand {
  id: string;
  name: string;
  description: string;
  promptTemplate: string;
  model?: ModelType | null;
  searchSetting?: string | null;
  driveToolMode?: DriveToolMode | null;
  // MCP server IDs (legacy data may still contain names; normalized on read).
  enabledMcpServers?: string[] | null;
}

// Shortcut key actions
export type ShortcutAction = "executeWorkflow";

// Shortcut key binding
export interface ShortcutKeyBinding {
  id: string;
  action: ShortcutAction;
  key: string;        // e.g. "F5", "e", "r"
  ctrlOrMeta: boolean; // Ctrl (Win/Linux) / Cmd (Mac)
  shift: boolean;
  alt: boolean;
  targetFileId?: string;   // For executeWorkflow: which workflow to run
  targetFileName?: string; // For executeWorkflow: display name
  silent?: boolean;        // Execute without opening the workflow screen
}

// Built-in shortcuts that cannot be overridden
export const BUILTIN_SHORTCUTS: { key: string; ctrlOrMeta: boolean; shift: boolean; alt: boolean }[] = [
  { key: "f", ctrlOrMeta: true, shift: true, alt: false },  // Search
  { key: "p", ctrlOrMeta: true, shift: false, alt: false },  // Quick Open
];

// Function keys that are allowed without modifiers
const FUNCTION_KEY_RE = /^F([1-9]|1[0-2])$/;
export function isFunctionKey(key: string): boolean {
  return FUNCTION_KEY_RE.test(key);
}

export function isBuiltinShortcut(binding: { key: string; ctrlOrMeta: boolean; shift: boolean; alt: boolean }): boolean {
  return BUILTIN_SHORTCUTS.some(
    (b) =>
      b.key.toLowerCase() === binding.key.toLowerCase() &&
      b.ctrlOrMeta === binding.ctrlOrMeta &&
      b.shift === binding.shift &&
      b.alt === binding.alt
  );
}

export function isValidShortcutKey(binding: { key: string; ctrlOrMeta: boolean; shift: boolean; alt: boolean }): boolean {
  if (!binding.key) return true; // Not yet assigned
  // Function keys are always allowed
  if (isFunctionKey(binding.key)) return true;
  // Shift alone is not enough — require Ctrl/Cmd or Alt
  return binding.ctrlOrMeta || binding.alt;
}

// User settings (stored in Drive as settings.json)
export interface UserSettings {
  /** Derived by the server; not persisted or trusted for server authorization. */
  localMode?: boolean;
  kakeratta?: import("./kakeratta").KakerattaSettings;
  apiPlan: ApiPlan;
  selectedModel: ModelType | null;
  /** Default model preferences survive switching the active chat provider. */
  providerDefaultModels?: Partial<Record<"apikey" | "openai" | "vertex" | "openrouter" | "opencodego", ModelType | "">>;
  mcpServers: McpServerConfig[];
  encryption: EncryptionSettings;
  secretManagerFolder: string;
  editHistory: EditHistorySettings;
  ragTopK: number;
  ragSettings: Record<string, RagSetting>;
  selectedRagSetting: string | null;
  okfRoot: string;
  systemPrompt: string;
  rootFolderName: string;
  language: Language | null;
  fontSize: FontSize;
  theme: Theme;
  slashCommands: SlashCommand[];
  plugins: PluginConfig[];
  agentPlugins: AgentPluginConfig[];
  ragRegistrationOnPush: boolean;
  syncConflictFolder: string;
  encryptedApiKey: string;
  apiKeySalt: string;
  /** API credentials are encrypted with the common password configured in General. */
  openai?: OpenAISettingsConfig;
  /** Jev is a decision/filter service, not a chat model. */
  searchProviders?: Partial<Record<SearchProvider, { encryptedApiKey: string; salt: string }>>;
  jev?: { encryptedApiKey?: string; salt?: string; useOpenRouter: boolean };
  compatibleProviders?: Partial<Record<CompatibleProvider, CompatibleProviderSettings>>;
  shortcutKeys: ShortcutKeyBinding[];
  showManagementFolders: boolean;
  chatHistoryLimit?: number | null;
  chatRouting?: "off" | "gemini" | "jev";
  maxSavedChatHistories: number;
  manualChatSaveFolder: string;
  /**
   * Advanced features, opt-in from Settings > General. The default experience
   * stays deliberately simple: dashboards, workflows, and RAG only appear once
   * the user turns them on.
   */
  dashboardEnabled: boolean;
  workflowEnabled: boolean;
  ragFeatureEnabled: boolean;
  /** Server-computed entitlement; never trust this client-side flag for API access. */
  ragAvailable?: boolean;
  webpageBuilderEnabled: boolean;
  /** Path of the dashboard to open on app launch (e.g. "Dashboards/home.dashboard"). */
  homeDashboard?: string | null;
  /**
   * When true and no org project is selected, chat runs on the service-wide
   * Vertex AI connection with a personal prepaid budget instead of the
   * user's own Gemini API key. Top-ups are purchased from Settings > General.
   */
  usePersonalVertex: boolean;
  /** Billing/credential source used by Vertex on the My Drive mount. */
  personalVertexSource?: "prepaid" | "own";
  /** Customer-owned Google Cloud project used on the My Drive mount. */
  personalVertexProjectId?: string;
  /** Vertex location for the customer-owned project. */
  personalVertexLocation?: string;
  // Hubwork (paid feature) - web app builder with Sheets/Gmail
  hubwork?: HubworkSettings;
}

export interface HubworkSpreadsheet {
  id: string;
  label?: string;
}

export interface HubworkAccountIdentity {
  spreadsheetId?: string;
  sheet: string;
  emailColumn: string;
}

export interface HubworkDataSource {
  spreadsheetId?: string;
  sheet: string;
  matchBy: string;
  fields: string[];
  limit?: number;
  sort?: string;
  shape?: "object" | "array";
}

export type HubworkRegisterFieldType = "text" | "email" | "tel" | "textarea" | "select";

export interface HubworkRegisterField {
  name: string;
  label: string;
  type?: HubworkRegisterFieldType;
  required?: boolean;
  options?: string[];
  maxLength?: number;
  pattern?: string;
}

export interface HubworkRegisterConfig {
  fields: HubworkRegisterField[];
  duplicatePolicy?: "silent-login" | "reject";
}

export interface HubworkAccountType {
  identity: HubworkAccountIdentity;
  data?: Record<string, HubworkDataSource>;
  register?: HubworkRegisterConfig;
}

/**
 * Resolve an account type by name with fallback:
 * 1. Exact match
 * 2. Case-insensitive match
 * 3. If only one account type exists, use it regardless of name
 */
export function resolveAccountType(
  accounts: Record<string, HubworkAccountType> | undefined,
  type: string,
): { key: string; accountType: HubworkAccountType } | null {
  if (!accounts) return null;
  // Exact match
  if (accounts[type]) return { key: type, accountType: accounts[type] };
  // Case-insensitive match
  const lower = type.toLowerCase();
  for (const [key, value] of Object.entries(accounts)) {
    if (key.toLowerCase() === lower) return { key, accountType: value };
  }
  // Single account type fallback
  const keys = Object.keys(accounts);
  if (keys.length === 1) return { key: keys[0], accountType: accounts[keys[0]] };
  return null;
}

export interface HubworkSchedule {
  workflowPath: string;
  cron: string;
  enabled: boolean;
  variables?: Record<string, string>;
  timezone?: string;
  retry?: number;
  timeoutSec?: number;
  concurrencyPolicy?: "allow" | "forbid";
  missedRunPolicy?: "skip" | "run-once";
}

export interface HubworkSettings {
  spreadsheets?: HubworkSpreadsheet[];
  accounts?: Record<string, HubworkAccountType>;
  schedules?: HubworkSchedule[];
  skillVersion?: string;
  customDomain?: string;
  accountId?: string;
  /** Organization that owns this Hubwork publication configuration. */
  orgId?: string;
  plan?: "lite" | "pro" | "business" | "granted";
  /** Billing currency for lite/pro plans. Missing means "jpy" (legacy accounts). */
  currency?: "jpy" | "usd";
  accountSlug?: string;
  defaultDomain?: string;
  billingStatus?: string;
  accountStatus?: string;
  domainStatus?: string;
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  apiPlan: "paid",
  selectedModel: null,
  mcpServers: [],
  encryption: DEFAULT_ENCRYPTION_SETTINGS,
  secretManagerFolder: "Secrets",
  editHistory: DEFAULT_EDIT_HISTORY_SETTINGS,
  ragTopK: 5,
  ragSettings: {},
  selectedRagSetting: null,
  okfRoot: "Knowledge",
  systemPrompt: "",
  rootFolderName: "kiokuflow",
  language: null,
  fontSize: 16,
  theme: "system",
  slashCommands: [],
  plugins: [],
  agentPlugins: [],
  ragRegistrationOnPush: false,
  syncConflictFolder: "sync_conflicts",
  encryptedApiKey: "",
  apiKeySalt: "",
  shortcutKeys: [],
  showManagementFolders: false,
  maxSavedChatHistories: 100,
  manualChatSaveFolder: "",
  dashboardEnabled: false,
  workflowEnabled: false,
  ragFeatureEnabled: false,
  webpageBuilderEnabled: false,
  homeDashboard: null,
  usePersonalVertex: false,
};

/** Fixed folder name for agent skills. */
export const SKILLS_FOLDER_NAME = "skills";
