import { EXTERNAL_SEARCH_INSTRUCTIONS, searchWeb } from "~/services/external-search";
import { chooseChatAdditions } from "~/services/chat-routing";
import { chatContinuation, chatRequestHistory, lastRetainedFileId } from "~/services/chat-request-history";
import { SHOW_WEBPAGE_BUILDER } from "~/config/feature-visibility";
import { resolveRagTopK } from "~/services/rag-search-options";
import { useState, useCallback, useRef, useEffect, useMemo, useImperativeHandle } from "react";
import { Plus, Trash2, ChevronDown, HardDrive, Loader2, Check, AudioLines } from "lucide-react";
import { ICON } from "~/utils/icon-sizes";
import type {
  Message,
  Attachment,
  CommandOverrides,
  ChatHistory,
  ChatHistoryItem,
  GeneratedImage,
  McpAppInfo,
  StreamChunk,
} from "~/types/chat";
import type { UserSettings, SearchProvider, ModelType, DriveToolMode, SlashCommand, GeminiReasoningEffort } from "~/types/settings";

import {
  getDefaultModelForPlan,
  getDriveToolModeConstraint,
  getEnabledMcpServers,
  normalizeSelectedMcpServerIds,
  supportsWebSearch,
} from "~/types/settings";
import type { TranslationStrings } from "~/i18n/translations";
import { MessageList } from "~/components/chat/MessageList";
import { ChatInput, type ChatInputHandle } from "~/components/chat/ChatInput";
import { LiveConversation } from "~/components/chat/LiveConversation";
import { getLiveProviders } from "~/services/live-session";
import { openAIChatWithToolsStream } from "~/services/openai-chat";
import { isExternalChatModel, getReasoningEfforts } from "~/types/settings";
import { EditConfirmationDialog } from "~/components/chat/EditConfirmationDialog";
import type { DriveEditProposal } from "~/engine/local-executor";
import { OkfUpdateDialog } from "~/components/chat/OkfUpdateDialog";
import { createNewDashboard, dashboardPath, listDashboardFiles } from "~/dashboard/dashboardFile";
import { requestOpenDashboard } from "~/dashboard/pendingDashboardOpen";
import { isGemihubOkfBundleName } from "~/services/gemihub-okf-manifest";
import { useI18n } from "~/i18n/context";
import { shouldUseImageModel } from "~/utils/keyword-detection";
import { isImageGenerationModel } from "~/types/settings";
import { isEncryptedFile, decryptWithPrivateKey, decryptFileContent } from "~/services/crypto-core";
import { cryptoCache } from "~/services/crypto-cache";
import { CryptoPasswordPrompt } from "~/components/shared/CryptoPasswordPrompt";
import {
  setCachedFile,
  getLocalSyncMeta,
  setLocalSyncMeta,
} from "~/services/indexeddb-cache";
import { getCachedApiKey, ensureCachedApiKey } from "~/services/api-key-cache";
import { chatStream } from "~/hooks/useLocalChat";
import { consumeChatStream } from "~/hooks/consume-chat-stream";
import { availableChatModels, startChatStream, usesInteractions } from "~/hooks/chat-dispatch";
import { executeInteractionsChat } from "~/hooks/useInteractionsChat";
import { useEnterpriseSelection } from "~/contexts/EnterpriseContext";
import { processDriveEvent } from "~/utils/drive-file-local";
import { useSkills } from "~/contexts/SkillContext";
import { useEditorContext } from "~/contexts/EditorContext";
import { readFileLocal, findFileByNameLocal } from "~/services/drive-local";
import type { ReviewResult } from "~/services/ai-workflow-generation";
import { OntologyContext, useOntologyChat } from "~/components/chat/ontology/OntologyContext";
import { isOntologyCandidate } from "~/services/chat-file-paths";
import { createOntologyContext, standaloneOntologyPrompt, type OntologyFileAction } from "~/services/ontology-files";
import { buildOkfSystemPrompt } from "~/services/okf-loader";
import { useOkfBundles } from "~/hooks/useOkfBundles";
import { TIMELINE_AI_INSTRUCTION } from "~/services/system-timeline";

export interface ChatOverrides extends CommandOverrides {
  draftContent?: string;
  skillId?: string;
}

const WEBPAGE_REVIEW_MAX_ITERATIONS = 1;
const WEBPAGE_BUILDER_SKILL_ID = "webpage-builder";

/** Built-in skill (by id) suggested for a file type open in the editor. */
type FileSkillKind = "markdown" | "canvas" | "base" | "dashboard";
const FILE_SKILL_BY_EXTENSION: Record<string, FileSkillKind> = {
  md: "markdown",
  markdown: "markdown",
  canvas: "canvas",
  base: "base",
  dashboard: "dashboard",
};

function fileSkillKindFor(fileName: string | null | undefined): FileSkillKind | null {
  const dot = fileName?.lastIndexOf(".") ?? -1;
  if (!fileName || dot < 0) return null;
  return FILE_SKILL_BY_EXTENSION[fileName.slice(dot + 1).toLowerCase()] ?? null;
}
const MCP_SELECTION_STORAGE_KEY = "gemihub:enabledMcpServers";
const MCP_PLUGIN_DEFAULTS_STORAGE_KEY = "gemihub:mcpPluginDefaults";
const MCP_PLUGIN_DEFAULTS_VERSION = "1";

type T = (key: keyof TranslationStrings) => string;

function isPlanApprovalMessage(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;

  return [
    /^(ok|okay|yes|y|sure|go ahead|proceed|continue|approved|approve)$/i,
    /^(looks good|sounds good|that works|do it)$/i,
    /^(進めて|続けて|そのまま|お願いします|お願い|承認|okです|了解|はい)$/i,
  ].some((pattern) => pattern.test(normalized));
}

function findOriginalUserDescription(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const text = (m.content ?? "").trim();
    if (text && !isPlanApprovalMessage(text)) return text;
  }
  return messages[messages.length - 1]?.content ?? "";
}

function formatReviewIssue(i: ReviewResult["issues"][number]): string {
  return `- [${i.severity}] ${i.description}`;
}

function formatReviewMessage(review: ReviewResult, t: T): string {
  const lines: string[] = [];
  if (review.verdict === "pass" && review.issues.length === 0) {
    lines.push(t("chat.autoReview.pass"));
    if (review.summary) lines.push("", review.summary);
    return lines.join("\n");
  }

  lines.push(t("chat.autoReview.fail"));
  if (review.summary) lines.push("", review.summary);
  if (review.issues.length > 0) {
    lines.push("", `**${t("chat.autoReview.issuesLabel")}:**`);
    for (const i of review.issues) lines.push(formatReviewIssue(i));
  }
  return lines.join("\n");
}

function buildReviewFixPrompt(review: ReviewResult, t: T): string {
  const issueList = review.issues
    .filter((i) => i.severity === "high")
    .map(formatReviewIssue)
    .join("\n");
  return t("chat.autoReview.fixPrompt").replace("{{issues}}", issueList);
}

interface RunAutoReviewArgs {
  savedWebFiles: Map<string, { path: string; action: "created" | "updated" }>;
  baseMessages: Message[];
  originalDescription: string;
  effectiveModel: ModelType;
  reviewerModel: ModelType;
  abortSignal: AbortSignal;
  t: T;
  saveResult: (msgs: Message[]) => Promise<void>;
  iterationCount: number;
  onScheduleAutoFix: (fixPrompt: string, originalDescription: string) => void;
  onPass: () => void;
}

async function runWebpageAutoReview(args: RunAutoReviewArgs): Promise<void> {
  const {
    savedWebFiles, baseMessages, originalDescription, effectiveModel, reviewerModel,
    abortSignal, t, saveResult, iterationCount, onScheduleAutoFix, onPass,
  } = args;

  const appendError = async (message: string) => {
    await saveResult([
      ...baseMessages,
      {
        role: "assistant",
        content: t("chat.autoReview.failed").replace("{{message}}", message),
        timestamp: Date.now(),
        model: effectiveModel,
      },
    ]);
  };

  const reads = await Promise.all(
    [...savedWebFiles.entries()].map(async ([fileId, { path, action }]) => {
      try {
        // usePendingFileMigration can swap a "new:" id for a real Drive id
        // mid-turn, so resolve by path to pick up the post-migration id.
        const resolvedId = fileId.startsWith("new:")
          ? (await findFileByNameLocal(path))?.id ?? fileId
          : fileId;
        const content = await readFileLocal(resolvedId);
        return { ok: true as const, path, content, action };
      } catch (err) {
        return { ok: false as const, path, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  if (abortSignal.aborted) return;
  const failed = reads.filter((r): r is { ok: false; path: string; error: string } => !r.ok);
  if (failed.length > 0) {
    // Fail loud rather than reviewing a partial set — a missing file would
    // otherwise read as a false pass.
    await appendError(
      failed.map((f) => `${f.path}: ${f.error}`).join("; "),
    );
    return;
  }
  const reviewFiles = reads
    .filter((r): r is { ok: true; path: string; content: string; action: "created" | "updated" } => r.ok)
    .map(({ path, content, action }) => ({ path, content, action }));
  if (reviewFiles.length === 0) return;

  let review: ReviewResult;
  try {
    const res = await fetch("/api/hubwork/webpage-review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: originalDescription, files: reviewFiles, model: reviewerModel }),
      signal: abortSignal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: string } | null;
      await appendError(body?.error ?? `HTTP ${res.status}`);
      return;
    }
    review = (await res.json()) as ReviewResult;
  } catch (err) {
    if (abortSignal.aborted) return;
    await appendError(err instanceof Error ? err.message : String(err));
    return;
  }

  const highSeverity = (review.issues ?? []).filter((i) => i.severity === "high");
  const shouldAutoFix =
    review.verdict === "fail"
    && highSeverity.length > 0
    && iterationCount < WEBPAGE_REVIEW_MAX_ITERATIONS;

  const body = formatReviewMessage(review, t)
    + (shouldAutoFix ? "\n\n" + t("chat.autoReview.autoFixing") : "");
  await saveResult([
    ...baseMessages,
    { role: "assistant", content: body, timestamp: Date.now(), model: effectiveModel },
  ]);

  if (shouldAutoFix) {
    onScheduleAutoFix(buildReviewFixPrompt(review, t), originalDescription);
  } else if (review.verdict === "pass") {
    onPass();
  }
}

interface ChatPanelProps {
  ontologyActionRef?: React.RefObject<OntologyFileAction | null>;
  composerRef?: React.RefObject<ChatInputHandle | null>;
  activeFile?: { id: string; name: string } | null;
  settings: UserSettings;
  rootFolderId: string;
  hasApiKey: boolean;
  hasEncryptedApiKey?: boolean;
  onNeedUnlock?: () => void;
  slashCommands?: SlashCommand[];
  onSkillWorkflowStart?: (workflowId: string, workflowName: string) => void;
  onSkillWorkflowEnd?: (workflowId: string, status: string) => void;
  onSkillWorkflowLog?: (log: import("~/engine/types").ExecutionLog) => void;
  /** Open a file in the main viewer (used for clickable skill chips). */
  onOpenFile?: (fileId: string, fileName: string, mimeType: string) => void;
  /** Navigate the main viewer back to the Dashboard (shown as an entry point on the empty chat state). */
  onGoToDashboard?: () => void;
  onRevealChat?: () => void;
}

export function ChatPanel({
  ontologyActionRef,
  composerRef,
  activeFile,
  settings,
  rootFolderId,
  hasApiKey,
  hasEncryptedApiKey = false,
  onNeedUnlock,
  slashCommands = [],
  onSkillWorkflowStart,
  onSkillWorkflowEnd,
  onSkillWorkflowLog,
  onOpenFile,
  onGoToDashboard,
  onRevealChat,
}: ChatPanelProps) {
  const { t, language: uiLanguage } = useI18n();
  const [editProposal, setEditProposal] = useState<{
    proposal: DriveEditProposal;
    resolve: (accepted: boolean) => void;
  } | null>(null);
  const confirmDriveEdit = useCallback((proposal: DriveEditProposal) =>
    new Promise<boolean>((resolve) => setEditProposal({ proposal, resolve })), []);
  const resolveDriveEdit = useCallback((accepted: boolean) => {
    if (!editProposal) return;
    editProposal.resolve(accepted);
    setEditProposal(null);
  }, [editProposal]);
  const {
    skills,
    activeSkillIds,
    toggleSkill,
    activateSkill,
    getActiveSkillsSystemPrompt,
    getActiveSkillWorkflows,
  } = useSkills();
  const editorCtx = useEditorContext();
  const {
    okfBundles,
    activeOkfBundleIds,
    toggleOkfBundle,
    refreshOkfBundles,
    gemihubUpdate,
    gemihubUpdating,
    gemihubUpdateError,
    applyGemihubUpdate,
    dismissGemihubUpdate,
  } = useOkfBundles(settings.okfRoot || "Knowledge");
  const [histories, setHistories] = useState<ChatHistoryItem[]>([]);

  // Session ID to track which chat session owns the UI; incremented on new/load chat
  // so background streams can detect they've been detached from the UI.
  const activeSessionIdRef = useRef(0);

  // Org project mount: chat runs on the tenant's Vertex AI via /api/chat and
  // history lives in the project storage. Ref mirror for long-lived callbacks.
  const enterpriseSelection = useEnterpriseSelection();
  const rootFolderRef = useRef(rootFolderId);
  rootFolderRef.current = rootFolderId;
  const enterpriseSelectionRef = useRef(enterpriseSelection);
  enterpriseSelectionRef.current = enterpriseSelection;

  // Fetch chat histories on mount
  useEffect(() => {
    const historyUrl = enterpriseSelection
      ? `/api/chat/history?projectId=${encodeURIComponent(enterpriseSelection.projectId)}`
      : "/api/chat/history";
    fetch(historyUrl)
      .then((res) => (res.ok ? res.json() : []))
      .then((data: ChatHistoryItem[]) => setHistories(data))
      .catch((e) => console.error("Failed to fetch chat histories:", e));
  }, [enterpriseSelection]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [activeChatFileId, setActiveChatFileId] = useState<string | null>(null);
  const [activeChatCreatedAt, setActiveChatCreatedAt] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingContent, setStreamingContent] = useState("");
  const [streamingThinking, setStreamingThinking] = useState("");
  const [streamingToolCalls, setStreamingToolCalls] = useState<Message["toolCalls"]>([]);
  const [streamingRagWarnings, setStreamingRagWarnings] = useState<string[]>([]);
  const [streamingRagSources, setStreamingRagSources] = useState<string[]>([]);
  const [streamingRagUsed, setStreamingRagUsed] = useState(false);
  const [streamingWebSearchUsed, setStreamingWebSearchUsed] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [chatListOpen, setChatListOpen] = useState(false);
  const [saveMarkdownState, setSaveMarkdownState] = useState<"idle" | "saving" | "saved">("idle");
  const savedMarkdownFilesRef = useRef(new Map<string, string>());
  const abortControllerRef = useRef<AbortController | null>(null);
  const MAX_BACKGROUND_STREAMS = 3;
  // AbortControllers for background (detached) streams, capped at MAX_BACKGROUND_STREAMS.
  const backgroundAbortControllersRef = useRef<AbortController[]>([]);
  // Serialize chat-history Drive writes per-chat so consecutive saves for
  // the same chat (e.g. the main stream's "done" commit followed quickly by
  // an auto-review appendError) can't race each other — but saves for
  // UNRELATED chats stay independent, so a stuck background save on one
  // chat can't stall the current chat's history / fileId updates. Map
  // entries are GC'd in-place once a chat's chain settles with no newer
  // enqueue behind it (see enqueueChatSave below).
  const saveQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  // Chat IDs that have been deleted — background streams check this to avoid
  // resurrecting a deleted chat when they complete.
  const deletedChatIdsRef = useRef<Set<string>>(new Set());
  const pendingSendRef = useRef<{ content: string; attachments?: Attachment[]; overrides?: ChatOverrides } | null>(null);
  const autoReviewIterationRef = useRef(0);
  // Carries the original user request into an auto-fix re-entry. Non-null on
  // re-entry means this is an auto-review turn (don't reset the iteration
  // counter, and reuse the description the reviewer saw).
  const pendingAutoReviewRef = useRef<{ originalDescription: string } | null>(null);

  // The skill that fits the file open in the editor. It is only offered on the
  // empty chat; opening a file never switches a skill on, so the selection the
  // user last made (even an empty one) carries over.
  const fileSkillSuggestion = useMemo(() => {
    const fileName = editorCtx.activeFileName;
    const kind = fileSkillKindFor(fileName);
    if (!fileName || !kind) return null;
    const skill = skills.find((s) => s.id === kind);
    if (!skill) return null;
    return {
      fileName: fileName.split("/").pop() || fileName,
      kind,
      skillName: skill.name,
      enabled: activeSkillIds.includes(skill.id),
      onEnable: () => activateSkill(skill.id),
    };
  }, [editorCtx.activeFileName, skills, activeSkillIds, activateSkill]);
  // Latest handleSend, so the deferred auto-fix reads the re-rendered closure
  // (which sees the appended review message).
  const handleSendRef = useRef<
    ((content: string, attachments?: Attachment[], overrides?: ChatOverrides) => Promise<void>) | null
  >(null);
  const localInputRef = useRef<ChatInputHandle>(null);
  const chatInputRef = composerRef ?? localInputRef;
  const currentPath = editorCtx.fileList.find(file => file.id === editorCtx.activeFileId)?.path || editorCtx.activeFileName;
  const currentNote = editorCtx.activeFileId && currentPath && editorCtx.activeFileContent != null
    && isOntologyCandidate(currentPath, settings.secretManagerFolder)
    ? { fileId: editorCtx.activeFileId, path: currentPath } : undefined;
  const { chat: ontology, clear: clearOntologies, dialog: ontologyDialog } = useOntologyChat(
    { rootFolderId, secretFolder: settings.secretManagerFolder,
      mount: enterpriseSelection ? `gcs:${enterpriseSelection.orgId}/${enterpriseSelection.projectId}` : null },
    currentNote,
    note => {
      activateSkill("ontology");
      const source = note ? [note.path, note.path === currentNote?.path ? editorCtx.activeFileContent ?? note.content : note.content] : [];
      chatInputRef.current?.setDraft(previous => [previous, t("ontology.prompt"), ...source].filter(Boolean).join("\n\n"));
    },
    onOpenFile ? file => onOpenFile(file.fileId, file.path, /\.md$/i.test(file.path) ? "text/markdown" : "application/json") : undefined,
  );
  useImperativeHandle(ontologyActionRef, () => ontology.inspect, [ontology]);
  const ontologyFiles = ontology.files;
  const chatViewGeneration = useRef(0);
  const hasForkDraft = useRef(false);
  const changeChatView = useCallback(() => {
    chatViewGeneration.current++;
    clearOntologies();
    if (hasForkDraft.current) chatInputRef.current?.setDraft("", []);
    hasForkDraft.current = false;
  }, [chatInputRef, clearOntologies]);
  const creatingDashboardRef = useRef(false);
  const [pendingEncryptedContent, setPendingEncryptedContent] = useState<string | null>(null);
  const [showCryptoPrompt, setShowCryptoPrompt] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const liveProviders = getLiveProviders(settings, enterpriseSelection, hasApiKey || hasEncryptedApiKey);
  const [live, setLive] = useState<{ root: string; started: boolean; onSave: (messages: Message[]) => void }>();
  const liveOpen = !!live;
  const hasLiveProvider = liveProviders.length > 0;
  const [loadingChat, setLoadingChat] = useState(false);
  useEffect(() => {
    if (live && (!hasLiveProvider || live.root !== rootFolderId)) setLive(undefined);
  }, [live, hasLiveProvider, rootFolderId]);

  // Project mount: the model list comes from the Vertex catalogue, narrowed
  // by the project's allowedModels; the user's apiPlan does not apply there.
  const availableModels = useMemo(
    () => availableChatModels(enterpriseSelection, settings.apiPlan, settings),
    [enterpriseSelection, settings],
  );
  const availableMcpServers = useMemo(() => getEnabledMcpServers(settings), [settings]);
  const defaultModel =
    settings.selectedModel || getDefaultModelForPlan(settings.apiPlan);
  const [selectedModel, setSelectedModel] = useState<ModelType>(defaultModel);
  // Keep the selection inside the active mount's model list (e.g. after
  // switching into a project whose allowedModels exclude the current model).
  useEffect(() => {
    if (availableModels.length > 0 && !availableModels.some((m) => m.name === selectedModel)) {
      setSelectedModel(availableModels.find((m) => m.name === defaultModel)?.name ?? availableModels[0].name);
    }
  }, [availableModels, selectedModel, defaultModel]);

  // RAG is an advanced, opt-in feature. Web Search is an independent control.
  const ragFeatureEnabled = settings.ragAvailable === true && settings.ragFeatureEnabled;
  const [selectedRagSetting, setSelectedRagSetting] = useState<string | null>(() => {
    try {
      const stored = localStorage.getItem("gemihub:selectedRagSetting");
      if (stored === "__websearch__") return null;
      if (stored !== null) return (settings.ragFeatureEnabled ?? false) ? stored || null : null;
    } catch { /* ignore */ }
    return null;
  });
  const [externalSearch, setExternalSearch] = useState<SearchProvider>();
  const searchProviders = (["tavily", "brave"] as const).filter(provider =>
    !enterpriseSelection && settings.searchProviders?.[provider]?.encryptedApiKey);
  const searchProvider = externalSearch && searchProviders.includes(externalSearch) ? externalSearch : undefined;
  const [webSearchEnabled, setWebSearchEnabled] = useState(() => {
    try {
      return localStorage.getItem("gemihub:webSearchEnabled") === "true"
        || localStorage.getItem("gemihub:selectedRagSetting") === "__websearch__";
    } catch { return false; }
  });
  const initialConstraint = getDriveToolModeConstraint(
    defaultModel,
    webSearchEnabled ? "__websearch__" : selectedRagSetting,
  );
  const [driveToolMode, setDriveToolMode] = useState<DriveToolMode>(
    initialConstraint.forcedMode ?? initialConstraint.defaultMode
  );
  const [enabledMcpServerIds, setEnabledMcpServerIds] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem(MCP_SELECTION_STORAGE_KEY);
      const defaultsApplied = localStorage.getItem(MCP_PLUGIN_DEFAULTS_STORAGE_KEY) === MCP_PLUGIN_DEFAULTS_VERSION;
      let selected: string[] = [];
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) selected = parsed;
      }
      if (!defaultsApplied) {
        for (const server of availableMcpServers) {
          if (!server.agentPlugin) continue;
          const id = server.id || server.name;
          if (!selected.includes(id)) selected.push(id);
        }
      }
      return selected;
    } catch { /* ignore */ }
    return [];
  });

  const [reasoningEffort, setReasoningEffort] = useState<GeminiReasoningEffort>("default");

  // Persist MCP selection to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(MCP_SELECTION_STORAGE_KEY, JSON.stringify(enabledMcpServerIds));
      localStorage.setItem(MCP_PLUGIN_DEFAULTS_STORAGE_KEY, MCP_PLUGIN_DEFAULTS_VERSION);
    } catch { /* ignore */ }
  }, [enabledMcpServerIds]);


  // Migrate legacy name-based selections to ID-based selections and drop stale entries.
  useEffect(() => {
    setEnabledMcpServerIds((prev) => {
      const normalized = normalizeSelectedMcpServerIds(prev, availableMcpServers);
      if (
        normalized.length === prev.length &&
        normalized.every((id, i) => id === prev[i])
      ) {
        return prev;
      }
      return normalized;
    });
  }, [availableMcpServers]);

  // Detach the currently running stream so it continues in the background.
  const detachActiveStream = useCallback(() => {
    activeSessionIdRef.current += 1;

    if (abortControllerRef.current) {
      backgroundAbortControllersRef.current.push(abortControllerRef.current);
      abortControllerRef.current = null;
      while (backgroundAbortControllersRef.current.length > MAX_BACKGROUND_STREAMS) {
        const oldest = backgroundAbortControllersRef.current.shift();
        oldest?.abort();
      }
    }

    setIsStreaming(false);
    setStreamingContent("");
    setStreamingThinking("");
    setStreamingToolCalls([]);
    setStreamingRagSources([]);
    setStreamingRagWarnings([]);
    setStreamingRagUsed(false);
    setStreamingWebSearchUsed(false);
  }, []);

  // ---- Chat history management ----
  const handleNewChat = useCallback(() => {
    changeChatView();
    if (isStreaming) {
      detachActiveStream();
    } else {
      activeSessionIdRef.current += 1;
    }
    setMessages([]);
    setActiveChatId(null);
    setActiveChatFileId(null);
    setActiveChatCreatedAt(null);
    setChatListOpen(false);
  }, [isStreaming, detachActiveStream, changeChatView]);

  const parseChatContent = useCallback((content: string) => {
    try {
      const chat = JSON.parse(content) as Partial<ChatHistory>;
      if (chat.messages) {
        setMessages(chat.messages as Message[]);
      }
      if (typeof chat.createdAt === "number") {
        setActiveChatCreatedAt(chat.createdAt);
      }
    } catch {
      // ignore
    }
  }, []);

  const handleSelectChat = useCallback(
    async (chatId: string, fileId: string) => {
      changeChatView();
      if (isStreaming) {
        detachActiveStream();
      } else {
        activeSessionIdRef.current += 1;
      }
      setChatListOpen(false);
      setActiveChatId(chatId);
      setActiveChatFileId(fileId);
      setActiveChatCreatedAt(
        histories.find((h) => h.id === chatId)?.createdAt ?? null
      );
      setMessages([]);

      setLoadingChat(true);
      try {
        // Project mount: chats live in project storage; load through the
        // tenant history route (returns parsed ChatHistory or an encrypted
        // envelope) instead of the Drive file read.
        const loadSelection = enterpriseSelectionRef.current;
        if (loadSelection) {
          const res = await fetch(
            `/api/chat/history?projectId=${encodeURIComponent(loadSelection.projectId)}&id=${encodeURIComponent(chatId)}`,
          );
          if (!res.ok) return;
          const data = await res.json();
          if (data.encrypted && typeof data.encryptedContent === "string") {
            const cachedKey = cryptoCache.getPrivateKey();
            if (cachedKey) {
              try {
                const plain = await decryptWithPrivateKey(data.encryptedContent, cachedKey);
                parseChatContent(plain);
                return;
              } catch { /* try other paths */ }
            }
            const cachedPw = cryptoCache.getPassword();
            if (cachedPw) {
              try {
                const plain = await decryptFileContent(data.encryptedContent, cachedPw);
                parseChatContent(plain);
                return;
              } catch { /* fall through to prompt */ }
            }
            setPendingEncryptedContent(data.encryptedContent);
            setShowCryptoPrompt(true);
            return;
          }
          parseChatContent(JSON.stringify(data));
          return;
        }
        const res = await fetch(
          `/api/drive/files?action=read&fileId=${fileId}`
        );
        if (res.ok) {
          const data = await res.json();
          if (data.content) {
            if (isEncryptedFile(data.content)) {
              // Try cached private key first
              const cachedKey = cryptoCache.getPrivateKey();
              if (cachedKey) {
                try {
                  const plain = await decryptWithPrivateKey(data.content, cachedKey);
                  parseChatContent(plain);
                  return;
                } catch { /* cached key failed, try password */ }
              }
              // Try cached password
              const cachedPw = cryptoCache.getPassword();
              if (cachedPw) {
                try {
                  const plain = await decryptFileContent(data.content, cachedPw);
                  parseChatContent(plain);
                  return;
                } catch { /* cached password failed */ }
              }
              // No cached credentials — show password prompt
              setPendingEncryptedContent(data.content);
              setShowCryptoPrompt(true);
            } else {
              parseChatContent(data.content);
            }
          }
        }
      } catch {
        // ignore
      } finally { setLoadingChat(false); }
    },
    [histories, parseChatContent, isStreaming, detachActiveStream, changeChatView]
  );

  const handleCryptoUnlock = useCallback(
    async (privateKey: string) => {
      setShowCryptoPrompt(false);
      if (pendingEncryptedContent) {
        try {
          const plain = await decryptWithPrivateKey(pendingEncryptedContent, privateKey);
          parseChatContent(plain);
        } catch {
          // ignore
        }
        setPendingEncryptedContent(null);
      }
    },
    [pendingEncryptedContent, parseChatContent]
  );

  const handleDeleteChat = useCallback(
    async (fileId: string) => {
      try {
        const delSelection = enterpriseSelectionRef.current;
        await fetch("/api/chat/history", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            delSelection
              ? { projectId: delSelection.projectId, chatId: fileId }
              : { fileId },
          ),
        });
        // Tombstone only after successful delete so background streams
        // don't lose data on transient network errors.
        const target = histories.find((h) => h.fileId === fileId);
        if (target) deletedChatIdsRef.current.add(target.id);
        setHistories((prev) => prev.filter((h) => h.fileId !== fileId));
        if (activeChatFileId === fileId) {
          handleNewChat();
        }
      } catch {
        // ignore
      }
    },
    [activeChatFileId, handleNewChat, histories]
  );

  // ---- Save chat ----
  // Low-level save: takes explicit chatId/createdAt to avoid stale closures in background streams.
  const saveChatToDisk = useCallback(
    async (
      updatedMessages: Message[],
      chatId: string,
      createdAt: number,
      opts: { viewGeneration?: number; title?: string } = {},
    ) => {
      if (updatedMessages.length === 0) return;
      // Skip if this chat was deleted while the stream was running
      if (deletedChatIdsRef.current.has(chatId)) return;

      const { viewGeneration, title } = opts;
      const now = Date.now();
      const chatHistory: ChatHistory = {
        id: chatId,
        title:
          title ||
          updatedMessages[0]?.content?.slice(0, 50) ||
          "Untitled Chat",
        messages: updatedMessages,
        createdAt,
        updatedAt: now,
      };

      try {
        const saveSelection = enterpriseSelectionRef.current;
        const res = await fetch("/api/chat/history", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            saveSelection
              ? { projectId: saveSelection.projectId, chatHistory }
              : chatHistory,
          ),
        });
        if (res.ok) {
          const data = await res.json();
          const fileId =
            typeof data.fileId === "string" ? data.fileId : "";
          if (viewGeneration === chatViewGeneration.current) {
            setActiveChatId(chatId);
            setActiveChatCreatedAt(createdAt);
            if (fileId) setActiveChatFileId(fileId);
          }
          setHistories((prev) => {
            const next = [{
              id: chatId,
              fileId: fileId || prev.find((h) => h.id === chatId)?.fileId || "",
              title: chatHistory.title,
              createdAt: chatHistory.createdAt,
              updatedAt: chatHistory.updatedAt,
              isEncrypted: chatHistory.isEncrypted,
            }, ...prev.filter((h) => h.id !== chatId)];
            return settings.maxSavedChatHistories > 0
              ? next.slice(0, settings.maxSavedChatHistories)
              : next;
          });
        }
      } catch {
        // ignore
      }
    },
    [settings.maxSavedChatHistories]
  );

  // Foreground save (convenience wrapper matching old signature)
  const saveChat = useCallback(
    async (updatedMessages: Message[], title?: string) => {
      const chatId = activeChatId || `chat-${Date.now()}`;
      const createdAt = activeChatCreatedAt ?? Date.now();
      await saveChatToDisk(updatedMessages, chatId, createdAt, { viewGeneration: chatViewGeneration.current, title });
    },
    [activeChatId, activeChatCreatedAt, saveChatToDisk]
  );

  // Create a stream session that tracks whether this stream still owns the UI.
  // Increments activeSessionIdRef so any prior stream detects it is no longer foreground.
  const createStreamSession = useCallback(() => {
    activeSessionIdRef.current += 1;
    const mySessionId = activeSessionIdRef.current;
    const viewGeneration = chatViewGeneration.current;
    const projectId = enterpriseSelectionRef.current?.projectId;
    const myChatId = activeChatId || `chat-${Date.now()}`;
    const myCreatedAt = activeChatCreatedAt ?? Date.now();
    const isActive = () => mySessionId === activeSessionIdRef.current;

    // Clear the incremental streaming buffers — called as soon as the final
    // assistant message is committed to `messages`, so the in-flight
    // streaming bubble doesn't double-render alongside it. Does NOT flip
    // isStreaming, because auto-review may still be running after the main
    // stream finishes and we want the spinner to keep indicating work.
    const clearStreamingBuffers = () => {
      if (!isActive()) return;
      setStreamingContent("");
      setStreamingThinking("");
      setStreamingToolCalls([]);
      setStreamingRagSources([]);
      setStreamingRagWarnings([]);
      setStreamingRagUsed(false);
      setStreamingWebSearchUsed(false);
    };

    // Fully release foreground UI — clear streaming buffers AND flip
    // isStreaming to false. Called from the outer `finally` block, which
    // runs after any auto-review has completed, so the spinner stays on
    // through the whole turn (main stream + review) and disappears only
    // when the turn is truly done.
    const releaseStreamingUi = () => {
      if (!isActive()) return;
      clearStreamingBuffers();
      setIsStreaming(false);
      abortControllerRef.current = null;
    };

    // Commit the final messages to the UI and enqueue a Drive save.
    //
    // UI commit is always synchronous — the final message (with usage /
    // token count) renders the instant this is called. The spinner stays
    // on through the whole turn: it's only released by the outer `finally`
    // → cleanup() path, so if auto-review follows this commit, the user
    // keeps seeing a spinner and won't push/commit/navigate away thinking
    // the turn is done.
    //
    // The returned promise resolves AFTER the Drive persist completes. The
    // main chat loop discards that promise (fire-and-forget) so the
    // handleSend flow doesn't block on Drive for normal chats. The auto-
    // review flow `await`s it so each review iteration's history is
    // durable before the next iteration queues more saves.
    const saveResult = async (msgs: Message[]): Promise<void> => {
      if (isActive()) {
        setMessages(msgs);
        // Pin the active chat to this session's id synchronously so a fast
        // follow-up send reuses the same chat instead of allocating a new
        // one. Old behavior relied on saveChatToDisk awaited inside this
        // function to do the same thing; with backgrounded saves we can't
        // wait for the server response to bind the id.
        setActiveChatId(myChatId);
        setActiveChatCreatedAt(myCreatedAt);
      }
      // Clear streaming buffers so the committed message fully replaces the
      // in-flight bubble. DO NOT release isStreaming here — that waits for
      // the whole turn (including any auto-review) to finish, via cleanup().
      clearStreamingBuffers();

      // A follow-up turn shares the view, but a fork or new chat owns a new one.
      const prev = saveQueuesRef.current.get(myChatId) ?? Promise.resolve();
      const persist = prev
        .catch(() => undefined)
        .then(() => {
          // A queued transcript can outlive a Drive or project switch.
          if (rootFolderRef.current !== rootFolderId || projectId !== enterpriseSelectionRef.current?.projectId) return;
          return saveChatToDisk(msgs, myChatId, myCreatedAt, { viewGeneration });
        })
        .catch((err) => {
          // saveChatToDisk already swallows network errors internally;
          // anything surfacing here is unexpected. Log so we don't lose it
          // silently, but don't propagate — that would poison the queue
          // (handled by the leading .catch on the next enqueue, but
          // clearing here is clearer intent).
          console.error("chat save failed", err);
        });
      saveQueuesRef.current.set(myChatId, persist);
      // GC: once this chain settles, drop the map entry — but only if no
      // newer enqueue has replaced us behind the scenes. Prevents the map
      // from growing unbounded for users who cycle through many chats.
      persist.finally(() => {
        if (saveQueuesRef.current.get(myChatId) === persist) {
          saveQueuesRef.current.delete(myChatId);
        }
      });
      return persist;
    };

    // Called in `finally` — idempotent safety net for paths that never hit
    // a "done" chunk (network failure, abort with no partial content).
    // On the happy path, saveResult has already released the UI.
    const cleanup = (myAbortController?: AbortController | null) => {
      if (isActive()) {
        releaseStreamingUi();
      } else if (myAbortController) {
        backgroundAbortControllersRef.current =
          backgroundAbortControllersRef.current.filter(ac => ac !== myAbortController);
      }
    };

    return { mySessionId, myChatId, myCreatedAt, isActive, saveResult, cleanup };
  }, [activeChatId, activeChatCreatedAt, saveChatToDisk, rootFolderId]);

  const lastFileIdInMessages = useMemo(
    () => lastRetainedFileId(messages, settings.chatHistoryLimit),
    [messages, settings.chatHistoryLimit],
  );

  // ---- Constraint-based auto-control ----
  const toolConstraint = useMemo(
    () => getDriveToolModeConstraint(selectedModel, webSearchEnabled ? "__websearch__" : selectedRagSetting),
    [selectedModel, selectedRagSetting, webSearchEnabled]
  );

  const applyConstraint = useCallback(
    (model: string, ragSetting: string | null) => {
      if (ragSetting === "__websearch__" && !supportsWebSearch(model)) {
        ragSetting = null;
        setSelectedRagSetting(null);
        try { localStorage.setItem("gemihub:selectedRagSetting", ""); } catch { /* ignore */ }
      }
      const c = getDriveToolModeConstraint(model, ragSetting);
      setDriveToolMode(c.forcedMode ?? c.defaultMode);
      // Modes that disable function calling should also disable MCP.
      if (c.forcedMode === "none") {
        setEnabledMcpServerIds([]);
      }
    },
    []
  );

  const handleRagSettingChange = useCallback(
    (name: string | null) => {
      setSelectedRagSetting(name);
      try { localStorage.setItem("gemihub:selectedRagSetting", name ?? ""); } catch { /* ignore */ }
      if (name) {
        setWebSearchEnabled(false);
        try { localStorage.setItem("gemihub:webSearchEnabled", "false"); } catch { /* ignore */ }
      }
      applyConstraint(selectedModel, name);
    },
    [selectedModel, applyConstraint]
  );

  const handleWebSearchChange = useCallback(
    (enabled: boolean) => {
      const next = enabled && supportsWebSearch(selectedModel);
      setWebSearchEnabled(next);
      try { localStorage.setItem("gemihub:webSearchEnabled", String(next)); } catch { /* ignore */ }
      if (next) {
        setSelectedRagSetting(null);
        try { localStorage.setItem("gemihub:selectedRagSetting", ""); } catch { /* ignore */ }
      }
      applyConstraint(selectedModel, next ? "__websearch__" : null);
    },
    [selectedModel, applyConstraint]
  );

  const handleModelChange = useCallback(
    (model: ModelType) => {
      setSelectedModel(model);
      if (isImageGenerationModel(model)) setExternalSearch(undefined);
      setReasoningEffort((effort) => getReasoningEfforts(model).includes(effort) ? effort : "default");
      if (webSearchEnabled && !supportsWebSearch(model)) {
        setWebSearchEnabled(false);
        try { localStorage.setItem("gemihub:webSearchEnabled", "false"); } catch { /* ignore */ }
      }
      applyConstraint(model, webSearchEnabled && supportsWebSearch(model) ? "__websearch__" : selectedRagSetting);
    },
    [selectedRagSetting, webSearchEnabled, applyConstraint]
  );

  // ---- Send message ----
  const handleSend = useCallback(
    async (content: string, attachments?: Attachment[], overrides?: ChatOverrides) => {
      if (liveOpen) return;
      if (!availableModels.some((model) => model.name === (overrides?.model || selectedModel))) {
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: t("chat.modelUnavailable"), timestamp: Date.now() },
        ]);
        return;
      }
      // Paid plan uses server-side API key; free plan needs local key
      const isPaidPlan = settings.apiPlan === "paid";
      // After a reload the in-memory copy is gone but the session still holds
      // the unlocked key; refill from it before falling back to the prompt.
      const localApiKey = getCachedApiKey() ?? (await ensureCachedApiKey());
      // Inside an org project no Gemini API key is needed — chat runs on the
      // tenant's Vertex AI.
      const projectSelection = enterpriseSelectionRef.current;
      // Inside an org project or using personal Vertex, no Gemini API key is
      // needed — chat runs on Vertex AI.
      if (!projectSelection && !isPaidPlan && !localApiKey && settings.usePersonalVertex !== true && !isExternalChatModel(overrides?.model || selectedModel)) {
        if (hasEncryptedApiKey && onNeedUnlock) {
          pendingSendRef.current = { content, attachments, overrides };
          onNeedUnlock();
          return;
        }
        // The key is optional, so "no key at all" is a normal state — say what
        // is missing instead of dropping the message silently.
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: t("chat.apiKeyMissing"), timestamp: Date.now() },
        ]);
        return;
      }

      const autoReviewEntry = pendingAutoReviewRef.current;
      pendingAutoReviewRef.current = null;
      if (!autoReviewEntry) autoReviewIterationRef.current = 0;

      // Apply overrides from slash commands
      let effectiveModel = overrides?.model || selectedModel;
      // Auto-switch to image model when image keywords detected
      if (!isExternalChatModel(effectiveModel) && !isImageGenerationModel(effectiveModel) && shouldUseImageModel(content)) {
        const available = availableModels;
        const preferredImage = available.find((m) => m.name === "gemini-3.1-flash-image-preview")
          || available.find((m) => m.name === "gemini-3-pro-image-preview");
        const fallbackImage = available.find((m) => m.isImageModel);
        if (preferredImage) {
          effectiveModel = preferredImage.name;
        } else if (fallbackImage) {
          effectiveModel = fallbackImage.name;
        }
      }
      const hasSearchOverride = overrides?.searchSetting !== undefined;
      const overrideSearchSetting = overrides?.searchSetting;
      const external = !hasSearchOverride && !isImageGenerationModel(effectiveModel) && !projectSelection ? searchProvider : undefined;
      const isWebSearch = !external && supportsWebSearch(effectiveModel) && (
        hasSearchOverride ? overrideSearchSetting === "__websearch__" : webSearchEnabled
      );
      const effectiveRagSetting = hasSearchOverride
        ? overrideSearchSetting === "__websearch__" ? null : (overrideSearchSetting ?? null)
        : isWebSearch ? null : selectedRagSetting;
      const requestedDriveToolMode = overrides?.driveToolMode || driveToolMode;
      const effectiveConstraint = getDriveToolModeConstraint(
        effectiveModel,
        isWebSearch ? "__websearch__" : effectiveRagSetting
      );
      const effectiveDriveToolMode =
        effectiveConstraint.forcedMode ?? requestedDriveToolMode;
      const functionToolsForcedOff =
        effectiveConstraint.locked && effectiveConstraint.forcedMode === "none";
      const mcpOverride = overrides?.enabledMcpServers !== undefined ? overrides.enabledMcpServers : null;

      // When skill invoked with no message, display /skillName
      let displayContent = content;
      if (!displayContent.trim() && overrides?.skillId) {
        const skill = skills.find(s => s.id === overrides.skillId);
        displayContent = skill ? `/${skill.name}` : `/${overrides.skillId}`;
      }

      const { draftContent, skillId, ...commandOverrides } = overrides ?? {};
      hasForkDraft.current = false;
      const userMessage: Message = {
        role: "user",
        content: displayContent,
        draftContent,
        ...(Object.keys(commandOverrides).length ? { commandOverrides } : {}),
        timestamp: Date.now(),
        attachments,
      };

      const updatedMessages = [...messages, userMessage];
      setMessages(updatedMessages);
      setStreamingContent("");
      setStreamingThinking("");
      setIsStreaming(true);

      const abortController = new AbortController();
      abortControllerRef.current = abortController;

      const { isActive, saveResult, cleanup: cleanupStream } = createStreamSession();

      const ragSetting =
        ragFeatureEnabled && effectiveRagSetting && !isWebSearch
          ? settings.ragSettings[effectiveRagSetting]
          : null;
      // Resolve the API path before any RAG diagnostics or async preparation
      // so hot-reloaded code cannot observe these flags in a later TDZ.
      const useInteractions = usesInteractions(settings, effectiveModel);
      const usePersonalVertex = !projectSelection && settings.usePersonalVertex === true;
      const ragStoreIds =
        ragSetting
          ? ragSetting.isExternal
            ? ragSetting.storeIds
            : ragSetting.storeId
              ? [ragSetting.storeId]
              : []
          : [];
      console.info("[RAG debug][client] prepared request", {
        selectedRagSetting,
        effectiveRagSetting,
        ragSettingFound: !!ragSetting,
        ragSettingType: ragSetting?.isExternal ? "external" : "internal",
        ragStoreIds,
        projectSelection: !!projectSelection,
      });

      const effectiveMcpIds = functionToolsForcedOff
        ? []
        : mcpOverride
        ? normalizeSelectedMcpServerIds(mcpOverride, availableMcpServers)
        : isWebSearch ? [] : enabledMcpServerIds;

      const sendStartTime = Date.now();
      let accumulatedContent = "";
      let accumulatedThinking = "";
      let accumulatedToolCalls: Message["toolCalls"] = [];
      let accumulatedToolResults: Message["toolResults"] = [];
      let ragUsed = false;
      let webSearchUsed = false;
      let webSearchSources: NonNullable<Message["webSearchSources"]> = [];
      let ragSources: string[] = [];
      let ragWarnings: string[] = [];
      let generatedImages: GeneratedImage[] = [];
      let mcpApps: McpAppInfo[] = [];
      const savedWebFiles = new Map<string, { path: string; action: "created" | "updated" }>();

      // Selecting a configured store means RAG is enabled for this request.
      // Show that immediately; server events enrich the chip with actual
      // referenced files when File Search returns results.
      if (ragStoreIds.length > 0) {
        ragUsed = true;
        if (isActive()) setStreamingRagUsed(true);
      }
      let finalMessagesForReview: Message[] | null = null;
      const commitResponse = (chunk?: StreamChunk) => {
        console.info("[RAG debug][client] finalizing assistant message", {
          ragUsed,
          ragSources,
          ragStoreIds,
        });
        if (chunk?.webSearchSources?.length) webSearchSources = chunk.webSearchSources;
        const assistantMessage: Message = {
          role: "assistant",
          content: accumulatedContent,
          timestamp: Date.now(),
          model: effectiveModel,
          interactionId: settings.chatHistoryLimit == null ? chunk?.interactionId || undefined : undefined,
          thinking: accumulatedThinking || undefined,
          toolCalls:
            accumulatedToolCalls && accumulatedToolCalls.length > 0
              ? accumulatedToolCalls
              : undefined,
          toolResults:
            accumulatedToolResults &&
            accumulatedToolResults.length > 0
              ? accumulatedToolResults
              : undefined,
          ragUsed: ragUsed || undefined,
          webSearchUsed: webSearchUsed || undefined,
          webSearchSources: webSearchSources.length > 0 ? webSearchSources : undefined,
          ragWarnings: ragWarnings.length ? ragWarnings : undefined,
          ragSources:
            ragSources.length > 0 ? ragSources : undefined,
          generatedImages:
            generatedImages.length > 0
              ? generatedImages
              : undefined,
          mcpApps:
            mcpApps.length > 0 ? mcpApps : undefined,
          usage: chunk?.usage || undefined,
          elapsedMs: Date.now() - sendStartTime,
        };

        const finalMessages = [
          ...updatedMessages,
          assistantMessage,
        ];
        finalMessagesForReview = finalMessages;
        // Fire-and-forget: UI commits synchronously inside saveResult,
        // Drive persist runs on the background queue. `void` discards
        // the returned persist promise so we don't block the auto-
        // review branch below — that branch awaits its OWN saveResult
        // calls, and the queue preserves ordering between our enqueue
        // here and the review's enqueues.
        void saveResult(finalMessages);
      };

      try {
        // Activate skill for future messages; pass as extra so current prompt includes it
        if (skillId) {
          activateSkill(skillId);
        }
        const requestMessages = chatRequestHistory(updatedMessages, settings.chatHistoryLimit);
        const extraSkillIds = overrides?.skillId ? [overrides.skillId] : [];
        const turnOkfIds = [...activeOkfBundleIds];
        const turnMcpIds = [...effectiveMcpIds];
        if (!projectSelection && (settings.chatRouting === "gemini" || settings.chatRouting === "jev")) {
          const additions = await chooseChatAdditions([
            ...skills.filter(skill => (skill.id !== WEBPAGE_BUILDER_SKILL_ID || (SHOW_WEBPAGE_BUILDER && settings.webpageBuilderEnabled))
              && !activeSkillIds.includes(skill.id) && !extraSkillIds.includes(skill.id)
              && (skill.id !== "skill-creator" || ["all", "noSearch"].includes(effectiveDriveToolMode)))
              .map(skill => ({ kind: "skill" as const, id: skill.id, name: skill.name, description: skill.description })),
            ...okfBundles.filter(bundle => !turnOkfIds.includes(bundle.id))
              .map(bundle => ({ kind: "knowledge" as const, id: bundle.id, name: bundle.name, description: bundle.description || bundle.name })),
            ...availableMcpServers.filter(server => !mcpOverride && !functionToolsForcedOff && !isWebSearch
              && Array.isArray(server.tools) && !turnMcpIds.includes(server.id || server.name))
              .map(server => ({ kind: "server" as const, id: server.id || server.name, name: server.name,
                description: server.tools!.map(tool => tool.name).join(", ") })),
          ], requestMessages, abortController.signal);
          for (const candidate of additions) {
            if (candidate.kind === "skill") extraSkillIds.push(candidate.id);
            if (candidate.kind === "knowledge") turnOkfIds.push(candidate.id);
            if (candidate.kind === "server") turnMcpIds.push(candidate.id);
          }
        }
        const skillPrompt = await getActiveSkillsSystemPrompt(extraSkillIds, settings.hubwork?.accounts);
        const allSkillIds = [...activeSkillIds, ...extraSkillIds];
        const okfRoot = settings.okfRoot || "Knowledge";
        const useOntology = !functionToolsForcedOff && !isImageGenerationModel(effectiveModel)
          && (ontologyFiles.length > 0 || turnOkfIds.length > 0 || allSkillIds.some(id => id === "ontology" || id === "okf-ontology"));
        const okfPrompt = await buildOkfSystemPrompt(okfRoot, turnOkfIds, useOntology);
        const ontologyPrompt = useOntology ? standaloneOntologyPrompt(ontologyFiles) : "";
        const webpageBuilderActive = allSkillIds.includes(WEBPAGE_BUILDER_SKILL_ID);

        // Inject Plan → Create → Verify instruction when webpage-builder skill is active
        // and the user's message looks like a web creation request
        let planInstruction = "";
        if (skillPrompt && webpageBuilderActive) {
            planInstruction = [
              "## IMPORTANT: Communication Style",
              "",
              "The user may not be familiar with IT or web development. Always:",
              "- Use plain, non-technical language. Avoid jargon (API, YAML, JSON, endpoint, etc.) unless absolutely necessary, and explain briefly when used.",
              "- Present choices and plans in a simple, easy-to-understand way.",
              "- Focus on WHAT the app will do from the user's perspective, not HOW it works internally.",
              "",
              "## CRITICAL: Plan Before Action — MANDATORY",
              "",
              "When the user requests to create, modify, or build web pages/APIs, you MUST follow this EXACT process. NEVER skip directly to creating files.",
              "",
              "1. **Plan FIRST** — Read `web/__gemihub/spec.md` and `web/__gemihub/schema.md` with `read_drive_file`. Then present a numbered list of ALL files you will create/modify (with full `web/` paths) and any schema changes needed. STOP here and wait for explicit user approval.",
              "2. **Create** — Only after the user approves, save files one by one using `run_skill_workflow`.",
              "3. **Verify** — After all saves, read back every file with `read_drive_file` and check against the skill's checklist. Fix any issues.",
              "",
              "Do NOT call `run_skill_workflow`, `migrate_spreadsheet_schema`, `create_drive_file`, or `update_drive_file` until the user explicitly approves the plan. If you call any of these tools before approval, they will be BLOCKED.",
            ].join("\n");
        }

        // Place langInstruction LAST so the model sees it right before generating — the
        // skill prompt is long and English-heavy, which otherwise biases the response
        // back toward English despite a leading language directive.
        //
        // Drive off the *resolved* UI language (settings.language falls back to
        // Accept-Language when null), so the chat matches what the user sees.
        // Raw settings.language was null for users who never explicitly picked
        // one, leaving no directive — which let the skill's Japanese sample
        // content bias the LLM into Japanese despite an English UI.
        const langInstruction = uiLanguage === "ja"
          ? [
              "## 応答言語",
              "",
              "**重要: すべての自然言語の出力は日本語で書いてください。** プラン、確認、質問、検証結果、エラー／ステータスメッセージ、およびスキルが管理するファイル（`web/__gemihub/spec.md`、`web/__gemihub/history.md`）を含む、毎ターンのすべての応答に適用されます。コード、ファイルパス、URL パス、識別子、シート名、カラム名などの技術トークンはそのまま維持し、散文のみを翻訳してください。",
            ].join("\n")
          : [
              "## Response Language",
              "",
              "**IMPORTANT: Write all natural-language output in English.** This applies to every turn's output — plans, confirmations, questions, verification results, error/status messages, and skill-managed files (`web/__gemihub/spec.md`, `web/__gemihub/history.md`). Preserve technical tokens such as code, file paths, URL paths, identifiers, sheet names, and column names as-is; translate only the prose. Even if the user writes in another language or the surrounding context (sheet contents, prior files) is in another language, continue responding in English.",
            ].join("\n");
        const fullSystemPrompt = [settings.systemPrompt, `Current local date and time: ${new Date().toString()}`, planInstruction, skillPrompt, okfPrompt, ontologyPrompt, TIMELINE_AI_INSTRUCTION, external ? EXTERNAL_SEARCH_INSTRUCTIONS : "", langInstruction]
          .filter(Boolean)
          .join("\n\n") || undefined;
        const skillWorkflows = getActiveSkillWorkflows(extraSkillIds);

        // Paid plan uses Interactions; personal Vertex takes priority for a
        // Drive-mount user who opted into it.
        console.info("[RAG debug][client] selected API path", {
          useInteractions,
          usePersonalVertex,
          projectSelection: !!projectSelection,
          ragStoreIds,
        });

        const chatCallbacks = {
          ontology: useOntology
            ? createOntologyContext(ontologyFiles, okfRoot, turnOkfIds, uiLanguage, settings.secretManagerFolder)
            : undefined,
          onWebSearch: external ? async (query: unknown) => {
            const response = await searchWeb(external, query, abortController.signal);
            webSearchUsed = true;
            if (isActive()) setStreamingWebSearchUsed(true);
            for (const { title, url } of response.results) {
              if (!webSearchSources.some(source => source.url === url)) webSearchSources.push({ title, url });
            }
            return response;
          } : undefined,
          onDriveEvent: (event: import("~/engine/local-executor").DriveEvent) => {
            if (
              webpageBuilderActive &&
              (event.type === "created" || event.type === "updated") &&
              typeof event.fileName === "string" &&
              event.fileName.startsWith("web/")
            ) {
              savedWebFiles.set(event.fileId, { path: event.fileName, action: event.type });
            }
            processDriveEvent(event).catch(() => {});
          },
          onMcpApp: (app: McpAppInfo) => {
            mcpApps = [...mcpApps, app];
          },
          onProposeDriveEdit: confirmDriveEdit,
          onSkillWorkflowStart,
          onSkillWorkflowEnd,
          onSkillWorkflowLog,
        };

        const previousInteractionId = useInteractions ? chatContinuation(messages, settings.chatHistoryLimit) : undefined;

        // Require explicit approval on the current turn before allowing
        // webpage-builder workflows to run. Prior workflow history in the same
        // thread should not unlock future unrelated requests.
        const needsPlanApproval =
          !!planInstruction && !isPlanApprovalMessage(content);

        const canUseProxy = true;
        const generator = startChatStream(
          {
            projectSelection,
            apiKey: localApiKey,
            previousInteractionId,
            model: effectiveModel,
            canUseProxy,
            messages: requestMessages,
            systemPrompt: fullSystemPrompt,
            skillWorkflows: skillWorkflows.length > 0 ? skillWorkflows : undefined,
            driveToolMode: effectiveDriveToolMode,
            mcpServerIds: turnMcpIds,
            ragStoreIds: ragStoreIds.length > 0 ? ragStoreIds : undefined,
            webSearchEnabled: isWebSearch,
            reasoningEffort,
            maxFunctionCalls: 50,
            functionCallWarningThreshold: 10,
            ragTopK: resolveRagTopK(settings.ragSettings[effectiveRagSetting || ""], settings.ragTopK),
            abortSignal: abortController.signal,
            requirePlanApproval: needsPlanApproval,
            settings,
            okfRoot: settings.okfRoot,
            activeOkfBundleIds: turnOkfIds,
          },
          chatCallbacks,
        );

        const completion = await consumeChatStream(generator, (chunk) => {
          if (abortController.signal.aborted) {
            throw new DOMException("The operation was aborted.", "AbortError");
          }
          switch (chunk.type) {
            case "drive_file_created":
              if (chunk.createdFile && !projectSelection) {
                chatCallbacks.onDriveEvent({ ...chunk.createdFile, type: "created", driveRootFolderId: rootFolderId });
              }
              break;
            case "text":
              accumulatedContent += chunk.content || "";
              if (isActive()) setStreamingContent(accumulatedContent);
              break;
            case "thinking":
              accumulatedThinking += chunk.content || "";
              if (isActive()) setStreamingThinking(accumulatedThinking);
              break;
            case "tool_call":
              if (chunk.toolCall) {
                accumulatedToolCalls = [
                  ...(accumulatedToolCalls || []),
                  chunk.toolCall,
                ];
                if (isActive()) setStreamingToolCalls([...accumulatedToolCalls]);
              }
              break;
            case "tool_result":
              if (chunk.toolResult) {
                accumulatedToolResults = [
                  ...(accumulatedToolResults || []),
                  chunk.toolResult,
                ];
              }
              break;
            case "rag_used":
              console.info("[RAG debug][client] received rag_used", chunk.ragSources ?? []);
              ragUsed = true;
              ragWarnings = chunk.ragWarnings || [];
              if (isActive()) setStreamingRagWarnings([...ragWarnings]);
              ragSources = chunk.ragSources || [];
              if (isActive()) {
                setStreamingRagUsed(true);
                setStreamingRagSources([...ragSources]);
              }
              break;
            case "web_search_used":
              webSearchUsed = true;
              ragSources = chunk.ragSources || [];
              if (isActive()) {
                setStreamingWebSearchUsed(true);
                setStreamingRagSources([...ragSources]);
              }
              break;
            case "image_generated":
              if (chunk.generatedImage) {
                generatedImages = [...generatedImages, chunk.generatedImage];
              }
              break;
            case "mcp_app":
              if (chunk.mcpApp) {
                mcpApps = [...mcpApps, chunk.mcpApp];
              }
              break;
            case "error":
              accumulatedContent +=
                `\n\n**Error:** ${chunk.error || "Unknown error"}`;
              if (isActive()) setStreamingContent(accumulatedContent);
              break;

          }
        });
        commitResponse(completion);

        if (
          completion &&
          webpageBuilderActive &&
          savedWebFiles.size > 0 &&
          finalMessagesForReview &&
          !abortController.signal.aborted
        ) {
          // Reviewer LLM must not be an image model — fall back when the turn
          // auto-switched to one, or when the user explicitly selected one.
          const baseModel = overrides?.model || selectedModel;
          const reviewerModel: ModelType = !isImageGenerationModel(baseModel)
            ? baseModel
            : getDefaultModelForPlan(settings.apiPlan);
          await runWebpageAutoReview({
            savedWebFiles,
            baseMessages: finalMessagesForReview,
            originalDescription:
              autoReviewEntry?.originalDescription
              ?? findOriginalUserDescription(finalMessagesForReview),
            effectiveModel,
            reviewerModel,
            abortSignal: abortController.signal,
            t,
            saveResult,
            iterationCount: autoReviewIterationRef.current,
            onScheduleAutoFix: (fixPrompt, originalDescription) => {
              autoReviewIterationRef.current += 1;
              pendingAutoReviewRef.current = { originalDescription };
              // Defer re-entry so the outer cleanup runs first, and route
              // through the ref so we pick up the re-rendered handleSend
              // closure (which sees the appended review message).
              setTimeout(() => {
                void handleSendRef.current?.(fixPrompt, undefined, {
                  skillId: WEBPAGE_BUILDER_SKILL_ID,
                });
              }, 0);
            },
            onPass: () => {
              autoReviewIterationRef.current = 0;
            },
          });
        }
      } catch (error) {
        if ((error as Error).name === "AbortError") {
          if (accumulatedContent || accumulatedThinking || accumulatedToolCalls?.length || generatedImages.length || mcpApps.length) {
            accumulatedContent += "\n\n*(Generation stopped)*";
            commitResponse();
          }
        } else {
          accumulatedContent += `\n\n**Error:** ${(error as Error).message || "Failed to get response"}`;
          commitResponse();
        }
      } finally {
        cleanupStream(abortController);
      }
    },
    [
      hasEncryptedApiKey,
      rootFolderId,
      onNeedUnlock,
      ragFeatureEnabled,
      messages,
      selectedModel,
      selectedRagSetting,
      webSearchEnabled,
      searchProvider,
      driveToolMode,
      enabledMcpServerIds,
      availableMcpServers,
      availableModels,
      settings,
      createStreamSession,
      reasoningEffort,
      activateSkill,
      getActiveSkillsSystemPrompt,
      getActiveSkillWorkflows,
      activeSkillIds,
      okfBundles,
      activeOkfBundleIds,
      ontologyFiles,
      skills,
      onSkillWorkflowStart,
      onSkillWorkflowEnd,
      onSkillWorkflowLog,
      confirmDriveEdit,
      liveOpen,
      t,
      uiLanguage,
    ]
  );

  // Retry pending send after API key becomes available (password prompt unlock)
  useEffect(() => {
    const handler = () => {
      const pending = pendingSendRef.current;
      if (pending) {
        pendingSendRef.current = null;
        handleSend(pending.content, pending.attachments, pending.overrides);
      }
    };
    window.addEventListener("api-key-cached", handler);
    return () => window.removeEventListener("api-key-cached", handler);
  }, [handleSend]);

  useEffect(() => {
    handleSendRef.current = handleSend;
  }, [handleSend]);

  const handleStop = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const handleSaveAsMarkdown = useCallback(async () => {
    if (saveMarkdownState !== "idle" || messages.length === 0) return;
    setSaveMarkdownState("saving");
    try {
      const title =
        histories.find((h) => h.id === activeChatId)?.title || "Chat";
      const content = messages.map((msg) =>
        `## ${msg.role === "user" ? "User" : (msg.model || "AI")}\n\n${msg.content.trim()}`
      ).join("\n\n");
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const dateTime = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const safeTitle = title.replace(/[\\/:*?"<>|#^[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Chat";
      const folder = (settings.manualChatSaveFolder || "").trim().replace(/^\/+|\/+$/g, "");
      const fileName = `${folder ? `${folder}/` : ""}${dateTime}_${safeTitle}.md`;
      const chatKey = activeChatId || String(messages[0].timestamp);
      const existingFileId = savedMarkdownFilesRef.current.get(chatKey);
      const res = await fetch("/api/drive/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: existingFileId ? "update" : "create",
          fileId: existingFileId,
          name: fileName,
          content,
          mimeType: "text/markdown",
        }),
      });
      if (!res.ok) throw new Error("Failed to save");
      const data = await res.json();
      const file = data.file;
      savedMarkdownFilesRef.current.set(chatKey, file.id);
      // Cache locally so it doesn't appear in Pull diff
      await setCachedFile({
        fileId: file.id,
        content,
        md5Checksum: file.md5Checksum ?? "",
        modifiedTime: file.modifiedTime ?? "",
        cachedAt: Date.now(),
        fileName: file.name,
      });
      try {
        const localMeta = await getLocalSyncMeta();
        if (localMeta) {
          localMeta.files[file.id] = {
            md5Checksum: file.md5Checksum ?? "",
            modifiedTime: file.modifiedTime ?? "",
          };
          localMeta.lastUpdatedAt = new Date().toISOString();
          await setLocalSyncMeta(localMeta);
        }
      } catch {
        // Non-critical
      }
      setSaveMarkdownState("saved");
      window.dispatchEvent(new Event("sync-complete"));
      setTimeout(() => setSaveMarkdownState("idle"), 3000);
    } catch (e) {
      console.error("Failed to save chat as markdown:", e);
      setSaveMarkdownState("idle");
    }
  }, [saveMarkdownState, messages, histories, activeChatId, settings.manualChatSaveFolder]);

  // ---- Compact conversation ----
  const handleCompact = useCallback(async () => {
    if (liveOpen || messages.length < 2 || isStreaming || isCompacting) return;
    setIsCompacting(true);

    try {
      // Save current chat first (preserves full history)
      await saveChat(messages);

      // Build conversation text for summarization
      const conversationText = messages
        .map((msg) => {
          const role = msg.role === "user" ? "User" : "Assistant";
          return `${role}: ${msg.content}`;
        })
        .join("\n\n");

      const summaryMessages: Message[] = [
        {
          role: "user",
          content: `Summarize the following conversation concisely. Preserve key information, decisions, file paths, and context that would be needed to continue the conversation. Output the summary in the same language as the conversation.\n\n---\n${conversationText}\n---`,
          timestamp: Date.now(),
        },
      ];

      // Call Gemini directly for compact (local key), or via Interactions API (paid plan)
      let summary = "";
      const compactApiKey = getCachedApiKey();
      if (isExternalChatModel(selectedModel) && !enterpriseSelectionRef.current && !settings.usePersonalVertex) {
        for await (const chunk of openAIChatWithToolsStream(selectedModel, summaryMessages, [], "You are a conversation summarizer. Output only the summary without any preamble.", undefined, { disableTools: true })) {
          if (chunk.type === "error") throw new Error(chunk.error);
          if (chunk.type === "text") summary += chunk.content || "";
        }
      } else if (compactApiKey) {
        const compactGenerator = chatStream(
          compactApiKey,
          selectedModel,
          summaryMessages as Message[],
          "You are a conversation summarizer. Output only the summary without any preamble.",
        );
        for await (const chunk of compactGenerator) {
          if (chunk.type === "text" && chunk.content) {
            summary += chunk.content;
          }
        }
      } else if (settings.apiPlan === "paid") {
        const compactGenerator = executeInteractionsChat({
          model: selectedModel,
          canUseProxy: true,
          messages: summaryMessages,
          systemPrompt: "You are a conversation summarizer. Output only the summary without any preamble.",
          driveToolMode: "none",
          mcpServerIds: [],
          maxFunctionCalls: 0,
        });
        for await (const chunk of compactGenerator) {
          if (chunk.type === "text" && chunk.content) {
            summary += chunk.content;
          }
        }
      } else {
        throw new Error("API key not available");
      }

      if (!summary.trim()) {
        throw new Error(t("chat.compactFailed"));
      }

      // Start a new chat with compact context
      const now = Date.now();
      const beforeCount = messages.length;
      const userMessage: Message = { role: "user", content: "/compact", timestamp: now };
      const compactedMessage: Message = {
        role: "assistant",
        content: `[${t("chat.compactedContext")}]\n\n${summary}`,
        timestamp: now + 1,
      };
      const newMessages = [userMessage, compactedMessage];

      // Reset to new chat BEFORE saving so saveChat doesn't overwrite the original
      const newChatId = `chat-${Date.now()}`;
      changeChatView();
      setActiveChatId(newChatId);
      setActiveChatFileId(null);
      setActiveChatCreatedAt(now);
      setMessages(newMessages);

      // Save directly with explicit new chat ID (avoids stale closure of activeChatId)
      const compactTitle = t("chat.compacted").replace("{{before}}", String(beforeCount)).replace("{{after}}", "2");
      const chatHistory: ChatHistory = {
        id: newChatId,
        title: compactTitle,
        messages: newMessages,
        createdAt: now,
        updatedAt: now,
      };
      try {
        const saveSelection = enterpriseSelectionRef.current;
        const res = await fetch("/api/chat/history", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            saveSelection
              ? { projectId: saveSelection.projectId, chatHistory }
              : chatHistory,
          ),
        });
        if (res.ok) {
          const data = await res.json();
          const fileId = typeof data.fileId === "string" ? data.fileId : "";
          if (fileId) setActiveChatFileId(fileId);
          setHistories((prev) => [
            { id: newChatId, fileId, title: compactTitle, createdAt: now, updatedAt: now },
            ...prev,
          ]);
        }
      } catch (e) { console.error("Failed to save compacted chat:", e); }
    } catch (error) {
      console.error("Compact failed:", error);
      // Show error to user via a temporary error message in chat
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: `**${t("chat.compactFailed")}:** ${error instanceof Error ? error.message : "Unknown error"}`,
          timestamp: Date.now(),
        },
      ]);
    } finally {
      setIsCompacting(false);
    }
  }, [liveOpen, messages, isStreaming, isCompacting, saveChat, selectedModel, settings.apiPlan, settings.usePersonalVertex, changeChatView, t]);

  // Draft (not send) a question about kiokuflow itself, enabling the installed
  // kiokuflow OKF help bundle if one is present, for the empty-chat "Ask about
  // kiokuflow" entry point.
  const handleAskAboutGemihub = useCallback(() => {
    const helpBundle = okfBundles.find((bundle) => isGemihubOkfBundleName(bundle.name));
    if (helpBundle && !activeOkfBundleIds.includes(helpBundle.id)) {
      toggleOkfBundle(helpBundle.id);
    }
    chatInputRef.current?.setDraft(t("chat.askAboutGemihubDraft"));
  }, [okfBundles, activeOkfBundleIds, toggleOkfBundle, t, chatInputRef]);

  // Create a new dashboard and navigate to it, for the empty-chat "New
  // Dashboard" entry point.
  const handleCreateDashboardFromChat = useCallback(async () => {
    // window.prompt blocks the page while open, but nothing disables this
    // button while the async work below runs — guard against a second click
    // (e.g. a slow connection) creating a genuine duplicate dashboard.
    if (creatingDashboardRef.current) return;
    const name = window.prompt(t("chat.newDashboardPrompt"))?.trim();
    if (!name) return;
    creatingDashboardRef.current = true;
    try {
      const existing = await listDashboardFiles();
      if (existing.some((entry) => entry.fileName === dashboardPath(name))) {
        alert(t("dashboard.dashboardNameExists"));
        return;
      }
      await createNewDashboard(name);
      requestOpenDashboard(dashboardPath(name));
      onGoToDashboard?.();
    } finally {
      creatingDashboardRef.current = false;
    }
  }, [onGoToDashboard, t]);

  return (
    <OntologyContext.Provider value={ontology}>
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Chat history selector */}
      <div className="border-b border-gray-200 dark:border-gray-800 px-2 py-1">
        <div className="flex items-center gap-1">
          {hasLiveProvider && <button type="button" onClick={() => {
            if (live) { onRevealChat?.(); return; }
            setChatListOpen(false);
            const { saveResult } = createStreamSession();
            setLive({ root: rootFolderId, started: false, onSave: value => {
              if (rootFolderRef.current === rootFolderId && !enterpriseSelectionRef.current) void saveResult(value);
            } });
          }} disabled={loadingChat || isStreaming || isCompacting} title="Live" className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded px-3 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 disabled:opacity-50 md:min-h-0 md:px-2 md:py-1 dark:text-blue-300 dark:hover:bg-gray-800"><AudioLines size={ICON.MD} />Live</button>}
          <button
            disabled={liveOpen}
            onClick={() => setChatListOpen(!chatListOpen)}
            className="flex min-w-0 flex-1 items-center gap-1 rounded px-2 py-1 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 text-left"
          >
            <ChevronDown size={ICON.SM} className={`shrink-0 ${chatListOpen ? "rotate-180" : ""}`} />
            <span className="truncate">{activeChatId
              ? histories.find((h) => h.id === activeChatId)?.title ||
                "Chat"
              : t("chat.newChat")}</span>
          </button>
          <button
            onClick={handleSaveAsMarkdown}
            disabled={saveMarkdownState === "saving" || messages.length === 0}
            className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-300 disabled:opacity-30 disabled:cursor-not-allowed"
            title={saveMarkdownState === "saved" ? t("chat.savedToDrive") : t("chat.saveToDrive")}
          >
            {saveMarkdownState === "idle" && <HardDrive size={ICON.MD} />}
            {saveMarkdownState === "saving" && <Loader2 size={ICON.MD} className="animate-spin" />}
            {saveMarkdownState === "saved" && <Check size={ICON.MD} className="text-green-500" />}
          </button>
          <button
            disabled={liveOpen}
            onClick={handleNewChat}
            className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-300"
            title={t("chat.newChat")}
          >
            <Plus size={ICON.MD} />
          </button>
        </div>

        {chatListOpen && (
          <div className="mt-1 max-h-48 overflow-y-auto border border-gray-200 dark:border-gray-700 rounded bg-white dark:bg-gray-900">
            {histories.length === 0 ? (
              <div className="px-3 py-2 text-xs text-gray-400">
                {t("chat.noHistory")}
              </div>
            ) : (
              histories.map((chat) => (
                <div
                  key={chat.id}
                  className={`group flex items-center gap-1 px-2 py-1.5 cursor-pointer text-sm hover:bg-gray-100 dark:hover:bg-gray-800 ${
                    chat.id === activeChatId
                      ? "bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300"
                      : "text-gray-700 dark:text-gray-300"
                  }`}
                  onClick={() => handleSelectChat(chat.id, chat.fileId)}
                >
                  <span className="flex-1 truncate">
                    {chat.title || "Untitled"}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!confirm(t("chat.confirmDelete"))) return;
                      handleDeleteChat(chat.fileId);
                    }}
                    className="p-0.5 text-gray-400 hover:text-red-500 opacity-0 group-hover:opacity-100"
                  >
                    <Trash2 size={ICON.SM} />
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Messages */}
      <MessageList
        live={live?.started}
        messages={messages}
        streamingContent={streamingContent}
        streamingThinking={streamingThinking}
        streamingToolCalls={streamingToolCalls}
        streamingRagSources={streamingRagSources}
        streamingRagWarnings={streamingRagWarnings}
        streamingRagUsed={streamingRagUsed}
        streamingWebSearchUsed={streamingWebSearchUsed}
        isStreaming={isStreaming}
        onFork={isStreaming || isCompacting || liveOpen ? undefined : index => {
          const message = messages[index];
          handleNewChat();
          setMessages(messages.slice(0, index));
          hasForkDraft.current = true;
          chatInputRef.current?.setDraft(message.draftContent ?? message.content, message.attachments ?? [], message.commandOverrides);
        }}
        isPro={settings.localMode || settings.hubwork?.plan === "business" || settings.hubwork?.plan === "granted"}
        {...((SHOW_WEBPAGE_BUILDER && (settings.webpageBuilderEnabled ?? false))
          ? { onBuildWebApp: () => handleSend("", undefined, { skillId: "webpage-builder" }) }
          : // Opt-in advanced feature (Settings > General). The Business plan
            // check in MessageList still applies on top of it.
            {})}
        {...((settings.dashboardEnabled ?? false)
          ? {
              onGoToDashboard,
              onCreateDashboard: () => void handleCreateDashboardFromChat(),
            }
          : // Dashboard is an opt-in advanced feature — with it off the empty
            // chat must not advertise it. Omitting both callbacks drops the
            // whole card in MessageList.
            {})}
        onAskAboutGemihub={handleAskAboutGemihub}
        fileSkill={fileSkillSuggestion}
      />

      {live && live.root === rootFolderId && hasLiveProvider && <LiveConversation
        providers={liveProviders} systemPrompt={settings.systemPrompt} messages={messages} historyLimit={settings.chatHistoryLimit}
        searchProviders={settings.searchProviders} initialFileAccess={driveToolMode === "all" || driveToolMode === "readOnly"}
        allowWriting={driveToolMode === "all" || driveToolMode === "noSearch"}
        fileContext={{ rootFolderId, files: editorCtx.fileList, secretFolder: settings.secretManagerFolder,
          currentFile: activeFile === null ? null : activeFile ? { ...activeFile, content: editorCtx.activeFileId === activeFile.id ? editorCtx.activeFileContent : null }
            : editorCtx.activeFileId ? { id: editorCtx.activeFileId, name: editorCtx.activeFileName || editorCtx.activeFileId, content: editorCtx.activeFileContent } : null }}
        ragSettings={ragFeatureEnabled ? settings.ragSettings : undefined} selectedRagSetting={selectedRagSetting}
        onStart={() => setLive({ ...live, started: true })} onReveal={onRevealChat} onTranscript={setMessages} onSave={live.onSave}
        onClose={() => setLive(undefined)}
      />}
      {/* Keep the text draft mounted while Live owns the composer. */}
      <div className={live?.started ? "hidden" : "contents"}>
      <ChatInput
        ref={chatInputRef}
        onSend={handleSend}
        historyScope={enterpriseSelection?.projectId || rootFolderId}
        // A Gemini API key is only needed on the Drive mount with the free
        // plan: an org project runs on the tenant's Vertex AI and the paid
        // plan goes through the server-side Interactions proxy.
        disabled={liveOpen || !availableModels.some((model) => model.name === selectedModel) || (!enterpriseSelection && settings.apiPlan !== "paid" && !hasApiKey && !getCachedApiKey() && !isExternalChatModel(selectedModel))}
        models={availableModels}
        selectedModel={selectedModel}
        onModelChange={handleModelChange}
        ragSettings={ragFeatureEnabled && Object.keys(settings.ragSettings ?? {}).length > 0 ? settings.ragSettings : undefined}
        selectedRagSetting={selectedRagSetting}
        onRagSettingChange={handleRagSettingChange}
        webSearchEnabled={webSearchEnabled}
        searchProviders={searchProviders}
        searchProvider={searchProvider}
        onWebSearchChange={(enabled, provider) => {
          setExternalSearch(provider);
          if (enabled !== webSearchEnabled) handleWebSearchChange(enabled);
        }}
        onStop={handleStop}
        isStreaming={isStreaming}
        driveToolMode={driveToolMode}
        onDriveToolModeChange={setDriveToolMode}
        mcpServers={availableMcpServers}
        enabledMcpServerIds={enabledMcpServerIds}
        onEnabledMcpServerIdsChange={setEnabledMcpServerIds}
        slashCommands={[
          ...slashCommands,
          ...skills.map((skill) => ({
            id: `__skill__${skill.id}`,
            name: skill.id,
            description: `${skill.name}${skill.description ? ` - ${skill.description}` : ""}`,
            promptTemplate: `/${skill.id} `,
          })),
        ]}
        lastFileIdInMessages={lastFileIdInMessages}
        driveToolModeLocked={toolConstraint.locked}
        driveToolModeReasonKey={toolConstraint.reasonKey as keyof TranslationStrings | undefined}
        reasoningEffort={reasoningEffort}
        onReasoningEffortChange={setReasoningEffort}
        onCompact={handleCompact}
        isCompacting={isCompacting}
        messageCount={messages.length}
        skills={skills}
        activeSkillIds={activeSkillIds}
        onToggleSkill={toggleSkill}
        onOpenSkill={onOpenFile ? (fileId, name) => onOpenFile(fileId, name, "text/markdown") : undefined}
        okfBundles={okfBundles}
        activeOkfBundleIds={activeOkfBundleIds}
        onToggleOkfBundle={toggleOkfBundle}
        onRefreshOkfBundles={refreshOkfBundles}
      />
      </div>

      {showCryptoPrompt && settings.encryption.encryptedPrivateKey && (
        <CryptoPasswordPrompt
          encryptedPrivateKey={settings.encryption.encryptedPrivateKey}
          salt={settings.encryption.salt}
          onUnlock={handleCryptoUnlock}
          onCancel={() => { setShowCryptoPrompt(false); setPendingEncryptedContent(null); }}
        />
      )}

      {editProposal && (
        <EditConfirmationDialog
          proposal={editProposal.proposal}
          language={uiLanguage}
          onConfirm={() => resolveDriveEdit(true)}
          onCancel={() => resolveDriveEdit(false)}
        />
      )}

      {gemihubUpdate && (
        <OkfUpdateDialog
          update={gemihubUpdate}
          updating={gemihubUpdating}
          error={gemihubUpdateError}
          onUpdate={() => void applyGemihubUpdate()}
          onClose={dismissGemihubUpdate}
        />
      )}
      {ontologyDialog}
    </div>
    </OntologyContext.Provider>
  );
}
