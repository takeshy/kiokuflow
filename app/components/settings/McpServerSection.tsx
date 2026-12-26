import { useCallback, useEffect, useState } from "react";
import { useI18n } from "~/i18n/context";
import { inputClass, Label } from "~/components/settings/shared";
import type { McpConnection } from "~/services/mcp-server/connections.server";

/** kiokuflow as an MCP server: its address, and the apps that were let in. */
export function McpServerSection() {
  const { t, language } = useI18n();
  const [address, setAddress] = useState("");
  const [connections, setConnections] = useState<McpConnection[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/mcp/connections");
      if (!response.ok) throw new Error();
      setConnections((await response.json()).connections);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    setAddress(`${window.location.origin}/mcp`);
    void load();
  }, [load]);

  const remove = async ({ id, clientName }: McpConnection) => {
    if (!confirm(t("settings.mcp.serveRemoveConfirm").replace("{name}", clientName))) return;
    setRemoving(id);
    try {
      const response = await fetch("/api/mcp/connections", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      if (!response.ok) throw new Error();
      setConnections((current) => current?.filter((connection) => connection.id !== id) ?? null);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setRemoving(null);
    }
  };

  const muted = "text-sm text-gray-500 dark:text-gray-400";
  return (
    <div className="mt-8 border-t border-gray-200 pt-6 dark:border-gray-700">
      <Label htmlFor="mcp-server-address">{t("settings.mcp.serveTitle")}</Label>
      <p id="mcp-server-hint" className={`mb-3 ${muted}`}>{t("settings.mcp.serveHint")}</p>
      <input id="mcp-server-address" readOnly value={address} aria-describedby="mcp-server-hint" onFocus={(event) => event.target.select()} className={inputClass} />
      <h3 className="mb-2 mt-6 text-sm font-medium text-gray-700 dark:text-gray-300">{t("settings.mcp.serveConnections")}</h3>
      {failed && <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-400">{t("settings.mcp.serveFailed")}</p>}
      {connections?.length === 0 && <p className={muted}>{t("settings.mcp.serveNone")}</p>}
      <ul className="space-y-2">
        {connections?.map((connection) => (
          <li key={connection.id} className="flex items-center justify-between gap-3 rounded-md border border-gray-200 px-3 py-2 dark:border-gray-700">
            <div className="min-w-0 break-words">
              <p className="text-sm text-gray-900 dark:text-gray-100">{connection.clientName} <span className="text-gray-500 dark:text-gray-400">({connection.host})</span></p>
              <p className={muted}>{connection.folder} · {t(connection.write ? "settings.mcp.serveWrite" : "settings.mcp.serveRead")} · {connection.createdAt && new Date(connection.createdAt).toLocaleDateString(language)}</p>
            </div>
            <button type="button" disabled={removing !== null} onClick={() => void remove(connection)} aria-label={`${t("settings.mcp.serveRemove")}: ${connection.clientName}, ${connection.folder}`}
              className="shrink-0 rounded-md px-2 py-1 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950">{t("settings.mcp.serveRemove")}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
