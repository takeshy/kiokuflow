import { useContext, useState, useRef, useEffect } from "react";
import { BookOpen, X, Plus, Diamond, Network, FilePlus2, FlaskConical } from "lucide-react";
import { useI18n } from "~/i18n/context";
import type { OkfBundle } from "~/services/okf-loader";
import { discoverOntologies, type OntologyFile } from "~/services/ontology-files";
import { OntologyContext } from "./ontology/OntologyContext";

interface OkfSelectorProps {
  bundles: OkfBundle[];
  activeBundleIds: string[];
  onToggleBundle: (bundleId: string) => void;
  /** Re-discover bundles (called when the dropdown opens). */
  onRefreshBundles?: () => void;
  disabled?: boolean;
}

export function OkfSelector({
  bundles,
  activeBundleIds,
  onToggleBundle,
  onRefreshBundles,
  disabled,
}: OkfSelectorProps) {
  const { t, language } = useI18n();
  const chat = useContext(OntologyContext);
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState<"all" | "okf" | "files" | "pick">("all");
  const [query, setQuery] = useState("");
  const [choices, setChoices] = useState<{ suggested: OntologyFile[]; all: OntologyFile[] }>();
  const dropdownRef = useRef<HTMLDivElement>(null);
  const secretFolder = chat?.workspace.secretFolder;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void discoverOntologies(secretFolder, controller.signal).then(value => {
      if (!controller.signal.aborted) setChoices(value);
    }).catch(() => { if (!controller.signal.aborted) setChoices({ suggested: [], all: [] }); });
    const onOutside = (e: MouseEvent) => {
      if (!dropdownRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", escape);
    return () => {
      controller.abort();
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, secretFolder]);

  if (!chat && !bundles.length) return null;
  const matches = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase());
  const filtered = group === "files" || group === "pick" ? [] : bundles.filter(b => matches(b.name + " " + b.id));
  const files = group === "okf" ? [] : (group === "pick" ? choices?.all : choices?.suggested)?.filter(f => matches(f.path + " " + (f.title ?? ""))) ?? [];
  const action = "flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-gray-700";
  const chip = "inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-white";
  const name = (file: OntologyFile) => file.title || file.path.split("/").pop()?.replace(/\.(md|jsonld|json)$/i, "");
  const sample = async () => {
    setOpen(false);
    const source = language === "ja" ? await import("../../../docs/examples/member-discount-ja.md?raw")
      : await import("../../../docs/examples/member-discount.md?raw");
    chat?.create(source.default, "Ontologies/member-discount.md");
  };

  return (
    <div className="relative flex flex-wrap items-center gap-1 px-3 py-1" ref={dropdownRef}>
      <BookOpen size={14} className="flex-shrink-0 text-gray-400 dark:text-gray-500" />
      {bundles.filter(b => activeBundleIds.includes(b.id)).map(bundle => (
        <span key={bundle.id} className={chip + " bg-teal-600"} title={bundle.id || "(root)"}>
          {bundle.hasOntology && <Network size={12} />}
          <span className="truncate">{bundle.name}</span>
          <button type="button" aria-label={t("ontology.remove")} onClick={() => onToggleBundle(bundle.id)} disabled={disabled} className="cursor-pointer"><X size={12} /></button>
        </span>
      ))}
      {chat?.files.map(file => (
        <span key={file.path} className={chip + " bg-indigo-600"} title={file.path}>
          <Diamond size={11} className="shrink-0" />
          <button type="button" className="cursor-pointer truncate hover:underline" title={t("ontology.test")} onClick={() => void chat.inspect(file)}>{name(file)}</button>
          <button type="button" className="cursor-pointer" onClick={() => chat.remove(file)} aria-label={t("ontology.remove")}><X size={12} /></button>
        </span>
      ))}
      <button
        type="button"
        onClick={() => {
          if (!open) { onRefreshBundles?.(); setChoices(undefined); setQuery(""); setGroup("all"); }
          setOpen(!open);
        }}
        disabled={disabled}
        className="inline-flex items-center justify-center w-5 h-5 p-0 rounded-full border border-dashed border-gray-400 bg-transparent text-gray-400 cursor-pointer hover:border-gray-600 hover:text-gray-600 dark:border-gray-500 dark:text-gray-500 dark:hover:border-gray-300 dark:hover:text-gray-300 disabled:opacity-50 shadow-none"
        title={t("okf.selector.title")} aria-label={t("ontology.knowledge")} aria-expanded={open}
      >
        <Plus size={12} />
      </button>
      {chat?.error && <span className="text-xs text-red-500" role="alert">{chat.error}</span>}
      {open && (
        <div className="absolute bottom-full left-2 z-30 mb-1 max-h-[min(50dvh,24rem)] w-[min(22rem,95%)] overflow-y-auto rounded-lg border border-gray-200 bg-white p-1.5 text-xs text-gray-800 shadow-lg dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100">
          <div className="flex flex-wrap gap-1 pb-1">
            {(["all", "okf", "files"] as const).map(tab => (
              <button key={tab} type="button" className="cursor-pointer rounded px-2 py-1 aria-pressed:bg-teal-600 aria-pressed:text-white"
                aria-pressed={tab === group} onClick={() => { setQuery(""); setGroup(tab); }}>
                {tab === "okf" ? "OKF" : t(`ontology.${tab}`)}
              </button>
            ))}
          </div>
          <input type="search" placeholder={t("ontology.search")} aria-label={t("ontology.search")} value={query}
            className="mb-1 w-full rounded border border-gray-300 p-1.5 dark:border-gray-600" onChange={e => setQuery(e.target.value)} />
          <div className="max-h-40 overflow-y-auto">
            {filtered.map(bundle => (
              <label key={bundle.id} className={action}>
                <input type="checkbox" checked={activeBundleIds.includes(bundle.id)} disabled={disabled} onChange={() => onToggleBundle(bundle.id)} />
                <span className="min-w-0 flex-1 truncate" title={bundle.id}>{bundle.name}<small className="block truncate opacity-70">{bundle.id || "(root)"}</small></span>
                {bundle.hasOntology && <Network size={12} />}<small>OKF</small>
              </label>
            ))}
            {chat && files.map(file => {
              const selected = chat.files.some(f => f.path === file.path);
              return <div className="flex items-center" key={file.fileId}>
                <label className={action + " min-w-0"} title={file.path}>
                  <input type="checkbox" checked={selected} onChange={() => selected ? chat.remove(file) : void chat.inspect(file, "use")} />
                  <span className="min-w-0 truncate">{name(file)}<small className="block truncate opacity-70">{file.path}</small></span>
                </label>
                <button type="button" className="cursor-pointer p-2" title={t("ontology.test")} aria-label={t("ontology.test")}
                  onClick={() => { setOpen(false); void chat.inspect(file); }}><FlaskConical size={14}/></button>
              </div>;
            })}
            {!filtered.length && !files.length && <div className="p-2 opacity-70">{t(!choices && group !== "okf" ? "ontology.busy" : "ontology.noFiles")}</div>}
          </div>
          {chat && <div className="mt-1 border-t border-gray-200 pt-1 dark:border-gray-700">
            <button type="button" className={action} onClick={() => { setGroup("pick"); setQuery(""); }}><BookOpen size={14}/>{t("ontology.pick")}</button>
            <button type="button" className={action} onClick={() => { setOpen(false); chat.create(); }}><FilePlus2 size={14}/>{t("ontology.create")}</button>
            <button type="button" className={action} onClick={() => void sample()}><FlaskConical size={14}/>{t("ontology.sample")}</button>
            {chat.active && <>
              <button type="button" className={action} onClick={() => { setOpen(false); void chat.inspect(chat.active!); }}>{t("ontology.current")}</button>
              <button type="button" className={action} onClick={() => { setOpen(false); void chat.inspect(chat.active!, "generate"); }}>{t("ontology.generate")}</button>
            </>}
          </div>}
        </div>
      )}
    </div>
  );
}
