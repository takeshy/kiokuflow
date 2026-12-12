import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AudioLines, X } from "lucide-react";
import { useI18n } from "~/i18n/context";
import { ragSettingDisplayName } from "~/config/branding";
import type { LiveProvider, LiveOptions } from "~/services/live-session";
import { LIVE_MODELS, LIVE_VOICES } from "~/services/openai-live";
import { EXTENDED_THINKING_MODEL, GEMINI_4_LIVE, GEMINI_LIVE_MODELS, GEMINI_LIVE_VOICES } from "~/services/gemini-live-config";
import { isLivePrivatePath, type LiveFileContext } from "~/services/live-file-tools";
import type { SearchProvider, UserSettings } from "~/types/settings";
import { LiveAudioDevices, savedLiveDevice } from "./LiveAudioDevices";
import { canRenderLiveSearchSuggestions } from "./LiveSearchSuggestions";

export const liveNames = { gemini: "Gemini", openai: "OpenAI", tavily: "Tavily", brave: "Brave Search" };
export interface LiveConfig {
  provider: LiveProvider;
  model: string;
  voice: string;
  thinkingLevel?: LiveOptions["thinkingLevel"];
  microphone: string;
  includeContext: boolean;
  fileAccess: boolean;
  writeAccess: boolean;
  autoApprove?: string;
  search: "none" | "google" | SearchProvider;
  rag: string;
}
export interface LiveSetupProps {
  providers: LiveProvider[];
  fileContext: LiveFileContext;
  allowWriting: boolean;
  initialFileAccess: boolean;
  ragSettings?: UserSettings["ragSettings"];
  selectedRagSetting?: string | null;
  searchProviders?: UserSettings["searchProviders"];
  historyLimit?: number | null;
}

const defaults = (provider: LiveProvider) => ({
  provider, model: provider === "gemini" ? GEMINI_LIVE_MODELS[0] : LIVE_MODELS[0],
  voice: provider === "gemini" ? GEMINI_LIVE_VOICES[0] : LIVE_VOICES[0], thinkingLevel: undefined,
});

export function LiveSetup({ providers, fileContext, allowWriting, initialFileAccess, ragSettings, selectedRagSetting, historyLimit,
  searchProviders, audio, previous, onStart, onCancel }: LiveSetupProps & {
  audio: HTMLAudioElement | null; previous?: LiveConfig;
  onStart: (config: LiveConfig) => void; onCancel: () => void;
}) {
  const ja = useI18n().language === "ja";
  const [busy, setBusy] = useState(false);
  const [searchSupported] = useState(canRenderLiveSearchSuggestions);
  const [unlocked, setUnlocked] = useState<Partial<Record<LiveProvider | SearchProvider, boolean>>>({});
  const indices = Object.entries(ragSettings ?? {}).filter(([, setting]) => setting.storeId);
  const [config, setConfig] = useState<LiveConfig>(() => ({
    ...defaults(providers[0]), includeContext: historyLimit !== 0, fileAccess: initialFileAccess, writeAccess: false,
    search: "none", rag: indices.some(([name]) => name === selectedRagSetting) ? selectedRagSetting! : "",
    ...previous, microphone: savedLiveDevice(fileContext.rootFolderId, "audioinput"),
  }));
  const { provider, model, voice, thinkingLevel, search, autoApprove } = config;
  const update = (patch: Partial<LiveConfig>) => setConfig(current => ({ ...current, ...patch }));
  const gemini = provider === "gemini";
  const models = gemini ? GEMINI_LIVE_MODELS : LIVE_MODELS;
  const voices = gemini ? GEMINI_LIVE_VOICES : LIVE_VOICES;
  const external = search === "tavily" || search === "brave" ? search : undefined;
  const missing = external && !searchProviders?.[external]?.encryptedApiKey;
  const locked = unlocked[provider] === false ? provider : external && unlocked[external] === false ? external : undefined;
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const targets = useMemo(() => {
    if (autoApprove === undefined) return [];
    const paths = new Set<string>();
    for (const file of fileContext.files) {
      const path = file.path || file.name;
      if (isLivePrivatePath(path, fileContext.secretFolder)) continue;
      if (/\.md$/i.test(path)) paths.add(path);
      for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) paths.add(path.slice(0, i + 1));
    }
    if (autoApprove) paths.add(autoApprove);
    return [...paths].sort();
  }, [fileContext.files, fileContext.secretFolder, autoApprove]);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const controller = new AbortController();
    void fetch("/api/web-search", { cache: "no-store", signal: controller.signal })
      .then(response => response.ok ? response.json() : {}).then(setUnlocked).catch(() => {});
    return () => { controller.abort(); previousFocus?.focus({ preventScroll: true }); };
  }, []);

  // Mobile chat sits inside a transformed swipe strip. Keep setup relative to the viewport.
  return createPortal(<div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-2 sm:p-4"
    onTouchStart={event => event.stopPropagation()} onTouchMove={event => event.stopPropagation()} onTouchEnd={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); onCancel(); }
      if (event.key !== "Tab") return;
      const items = panel.current?.querySelectorAll<HTMLElement>("button:enabled,select:enabled,input:enabled");
      const first = items?.[0], last = items?.[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }}>
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="live-title"
      className="flex max-h-[calc(100dvh-1rem)] w-full min-w-0 max-w-2xl flex-col overflow-hidden rounded-2xl bg-white text-sm text-gray-900 shadow-xl sm:max-h-[94dvh] dark:bg-gray-900 dark:text-gray-100">
      <header className="flex shrink-0 items-center justify-between border-b border-gray-200 py-1 pr-2 pl-4 sm:py-2 sm:pl-5 dark:border-gray-700">
        <h2 id="live-title" className="flex items-center gap-2 text-lg font-semibold"><AudioLines size={21} className="text-blue-600 dark:text-blue-400" />Live · {liveNames[provider]}</h2>
        <button ref={closeButton} type="button" aria-label={ja ? "閉じる" : "Close"} onClick={onCancel} className="flex size-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 focus-visible:outline-blue-500 dark:text-gray-300 dark:hover:bg-gray-800"><X size={20} /></button>
      </header>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 wrap-anywhere sm:px-5 sm:py-4">
        <p className="text-gray-600 dark:text-gray-300">{ja ? `音声を${liveNames[provider]}に送信します。応答はAI音声です。API利用料がかかります。` : "Audio goes to the selected provider. The reply uses an AI-generated voice. API charges apply."}</p>
        <div className="live-fields live-models">
          <label>{ja ? "プロバイダー" : "Provider"}<select value={provider} disabled={providers.length === 1} onChange={event => {
            const next = event.target.value as LiveProvider;
            update({ ...defaults(next), search: next !== "gemini" && search === "google" ? "none" : search });
          }}>{providers.map(item => <option value={item} key={item}>{liveNames[item]}</option>)}</select></label>
          <label>{ja ? "モデル" : "Model"}<select title={model} value={model} onChange={event => update({ model: event.target.value, thinkingLevel: undefined })}>
            {models.map(item => <option key={item}>{item}</option>)}
          </select></label>
          <label>{ja ? "声" : "Voice"}<select value={voice} onChange={event => update({ voice: event.target.value })}>
            {voices.map(item => <option key={item}>{item}</option>)}
          </select></label>
          {(model === GEMINI_4_LIVE || model === EXTENDED_THINKING_MODEL) && <label>{ja ? "思考レベル" : "Thinking level"}<select
            value={thinkingLevel ?? (model === GEMINI_4_LIVE ? "" : "LOW")} onChange={event => update({ thinkingLevel: (event.target.value || undefined) as LiveConfig["thinkingLevel"] })}>
            {model === GEMINI_4_LIVE && <option value="">{ja ? "高速" : "Fast"}</option>}
            <option value="LOW">{ja ? "低" : "Low"}</option><option value="MEDIUM">{ja ? "中" : "Medium"}</option><option value="HIGH">{ja ? "高" : "High"}</option>
          </select></label>}
        </div>
        <LiveAudioDevices busy={busy} root={fileContext.rootFolderId} audio={audio} ja={ja} microphone={config.microphone} onMicrophone={microphone => update({ microphone })} onBusy={setBusy} />
        <div className="border-t border-gray-200 pt-2 dark:border-gray-700">
          <div className="flex flex-wrap gap-x-4">
            {historyLimit !== 0 && <label className="live-check"><input type="checkbox" checked={config.includeContext} onChange={event => update({ includeContext: event.target.checked })} />{ja ? "チャットを引き継ぐ" : "Use chat context"}</label>}
            <label className="live-check"><input type="checkbox" checked={config.fileAccess} onChange={event => update({ fileAccess: event.target.checked })} />{ja ? "ファイル参照・検索" : "Read and search files"}</label>
            {allowWriting && <label className="live-check"><input type="checkbox" checked={config.writeAccess} onChange={event => update({ writeAccess: event.target.checked, autoApprove: undefined })} />{ja ? "ノート作成・編集" : "Create and edit notes"}</label>}
          </div>
          {config.fileAccess && fileContext.currentFile && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{ja ? "現在のファイル · " : "Current file · "}{fileContext.currentFile.name}</p>}
          {allowWriting && config.writeAccess && <div className="mt-2 rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-800">
            <label className="live-check"><input type="checkbox" checked={autoApprove !== undefined} onChange={event => update({ autoApprove: event.target.checked ? "" : undefined })} />{ja ? "この通話で変更を自動承認" : "Auto-approve edits for this call"}</label>
            {autoApprove !== undefined && <div className="live-fields"><label className="col-span-full">{ja ? "自動承認の対象" : "Auto-approval scope"}<select value={autoApprove} onChange={event => update({ autoApprove: event.target.value })}>
              <option value="">{ja ? "すべての編集可能なノート" : "All editable notes"}</option>
              {targets.map(path => <option key={path}>{path}</option>)}
            </select></label></div>}
          </div>}
        </div>
        <div className="live-fields">
          <label className={indices.length ? "" : "col-span-full"}>{ja ? "ウェブ検索" : "Web search"}<select value={search} onChange={event => update({ search: event.target.value as LiveConfig["search"] })}>
            <option value="none">{ja ? "使用しない" : "Off"}</option>
            {gemini && searchSupported && <option value="google">Google Search</option>}
            <option value="tavily">Tavily</option><option value="brave">Brave Search</option>
          </select></label>
          {indices.length > 0 && <label>RAG<select value={config.rag} onChange={event => update({ rag: event.target.value })}>
            <option value="">{ja ? "使用しない" : "Off"}</option>
            {indices.map(([name]) => <option key={name} value={name}>{ragSettingDisplayName(name)}</option>)}
          </select></label>}
        </div>
        {external && !missing && <p className="text-xs text-gray-600 dark:text-gray-300">{ja ? `検索語を${liveNames[external]}に送信します。別途利用料がかかる場合があります。` : `Queries go to ${liveNames[external]}. Additional charges may apply.`}</p>}
        <p className="text-xs text-gray-600 dark:text-gray-300">{search === "google"
          ? (ja ? "Google 検索を使うと、文字起こしは通話中のみ表示され、履歴には保存されません。" : "With Google Search, the transcript is visible only in this call and excluded from history.")
          : (ja ? "文字起こしをチャット履歴に保存します。" : "The transcript is saved to chat history.")}</p>
      </div>
      <footer className="safe-area-bottom shrink-0 border-t border-gray-200 px-4 sm:px-5 dark:border-gray-700">
        {(missing || locked) && <p role="alert" className="mt-2 text-sm text-amber-800 dark:text-amber-300">{missing && external
          ? (ja ? `設定 → AIプロバイダー → ウェブ検索で${liveNames[external]}のAPIキーを登録してください。` : `Add your ${liveNames[external]} key in Settings → AI providers → Web search.`)
          : locked && (ja ? `一般設定で${liveNames[locked]}のAPIキーのロックを解除してください。` : `Unlock your ${liveNames[locked]} key in General settings.`)}</p>}
        <div className="flex gap-2 py-3">
          <button type="button" className="live-button bg-blue-600 text-white hover:bg-blue-700" disabled={busy || !!missing || !!locked} onClick={() => onStart(config)}>{ja ? "会話を開始" : "Start conversation"}</button>
          <button type="button" className="live-button border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800" onClick={onCancel}>{ja ? "キャンセル" : "Cancel"}</button>
        </div>
      </footer>
    </div>
  </div>, document.body);
}
