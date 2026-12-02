import { useState } from "react";
import { isManualChatModelId, type ProviderSettingsDraft } from "~/services/provider-settings-drafts";
import type { CompatibleProvider } from "~/types/settings";
import { inputClass } from "./shared";

export function ManualChatModel({ provider, ja, busy, draft, onChange }: {
  provider: "openai" | CompatibleProvider; ja: boolean; busy: boolean;
  draft: ProviderSettingsDraft; onChange: (draft: ProviderSettingsDraft) => void;
}) {
  const [value, setValue] = useState("");
  const id = value.trim();
  return <div className="flex items-end gap-2">
    <label className="min-w-0 flex-1 text-sm">{ja ? "チャットモデル ID を手入力" : "Manual chat model ID"}
      <input className={inputClass} value={value} disabled={busy} onChange={event => setValue(event.target.value)} />
    </label>
    <button type="button" className="rounded border px-3 py-2 text-sm disabled:opacity-50"
      disabled={busy || !isManualChatModelId(provider, id) || draft.enabledModels.includes(id)}
      onClick={() => {
        onChange({ ...draft, manualModels: [...new Set([...(draft.manualModels ?? []), id])],
          enabledModels: [...draft.enabledModels, id], dirty: true });
        setValue("");
      }}>{ja ? "追加" : "Add"}</button>
  </div>;
}
