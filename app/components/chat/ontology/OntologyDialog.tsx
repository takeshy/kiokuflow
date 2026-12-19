// Adapted from obsidian-llm-hub-common. See THIRD_PARTY_NOTICES.md.
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  evaluateOntologyTest, extractOntologyFacts, extractOntologyJSON, ontologyDocument, schemaFromJSON,
  schemaToJSON, schemaToJSONLD, validateOntology, type EvaluationResult,
} from "onto-ts";
import { useI18n } from "~/i18n/context";
import { saveOntologyNote, validOntologyPath } from "~/services/ontology-files";
import type { OntologyChat, OntologyPanelState } from "./OntologyContext";
import { OntologyComments } from "./OntologyComments";
import { OntologyGraph } from "./OntologyGraph";
import { Issues, OntologyResult } from "./OntologyResult";

const example = schemaToJSONLD(schemaFromJSON({
  format: "onto-schema/1", prefix: "https://example.org/rules#",
  properties: { price: { type: "integer", functional: true } },
  concepts: { LowPrice: { equivalentTo: [{ op: "dataSome", property: "price", range: { lt: 100 } }] } },
}));
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const starter = pretty({ individuals: { item: { values: {} } } });
const exampleTest = pretty({ individuals: { item: { values: { price: 90 } } }, expected: { item: { LowPrice: "entailed" } } });

interface PanelProps extends OntologyPanelState {
  chat: OntologyChat;
  close(): void;
}

export default function OntologyDialog({ chat, file, content, suggestedPath, close }: PanelProps) {
  const { t, language: lang } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const [saved, setSaved] = useState(content);
  const [raw, setRaw] = useState(() => content == null ? pretty(example) : extractOntologyJSON(content) ?? content);
  const [path, setPath] = useState(suggestedPath || t("ontology.new") + ".md");
  const [initial, setInitial] = useState(() => content == null ? exampleTest : extractOntologyFacts(content) ?? starter);
  const [facts, setFacts] = useState(initial);
  const [result, setResult] = useState<EvaluationResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const checked = useMemo(() => validateOntology(raw, { lang }), [raw, lang]);
  const graph = useMemo(() => checked.ok ? schemaToJSON(checked.schema) : null, [checked]);
  const editFacts = (text: string) => {
    setFacts(text); setResult(null); setError("");
  };
  const editRule = (text: string) => {
    const definition = extractOntologyJSON(text);
    setRaw(definition ?? text);
    setResult(null); setError("");
    if (definition || (initial === exampleTest && facts === exampleTest)) {
      const next = extractOntologyFacts(text) ?? starter;
      setInitial(next); editFacts(next);
    }
  };
  const run = () => {
    if (!checked.ok) return;
    setError("");
    setResult(evaluateOntologyTest(checked.schema, facts, { evidence: false, lang }));
  };
  const updateComments = async (next: string) => {
    if (file && saved) {
      if (saved !== raw && (extractOntologyJSON(saved) !== raw || saved.indexOf(raw) !== saved.lastIndexOf(raw))) {
        throw new Error(t("ontology.changed"));
      }
      const updated = saved.replace(raw, () => next);
      try {
        await saveOntologyNote(chat.workspace, file.path, updated, { ...file, content: saved });
      } catch { throw new Error(t("ontology.changed")); }
      setSaved(updated);
    }
    setRaw(next);
    setResult(null);
  };
  const save = async () => {
    if (!checked.ok || busy) return;
    const target = path.trim();
    if (!validOntologyPath(target, chat.workspace.secretFolder)) {
      setError(t("ontology.badPath")); return;
    }
    setBusy(true);
    try {
      const hasTest = facts.trim() && (facts !== starter || (content && extractOntologyFacts(content)));
      if (hasTest) {
        const testResult = evaluateOntologyTest(checked.schema, facts, { evidence: false, lang });
        if (testResult.status === "invalid_facts") {
          setResult(testResult); setError(t("ontology.invalid_facts")); setBusy(false);
          return;
        }
      }
      const doc = ontologyDocument(checked.schema, {
        title: checked.schema.title || target.split("/").pop()!.slice(0, -3),
        ...(hasTest ? { facts: JSON.parse(facts) } : {}),
      });
      const created = await saveOntologyNote(chat.workspace, target, doc);
      chat.select({ ...created, title: checked.schema.title || undefined });
      close();
    } catch (err) { setError(t("ontology.badPath") + " " + String(err)); setBusy(false); }
  };
  const selected = chat.files.some(f => f.path === file?.path);
  return <dialog ref={dialog} onCancel={close} aria-labelledby="ontology-title"
    className="m-auto max-h-[90dvh] w-[min(94vw,42rem)] overflow-y-auto rounded-xl bg-white text-gray-900 shadow-2xl backdrop:bg-black/40 dark:bg-gray-900 dark:text-gray-100">
    <header className="sticky top-0 z-10 flex items-center justify-between border-b border-gray-200 bg-inherit px-5 py-3 dark:border-gray-700">
      <h2 id="ontology-title" className="font-semibold">{t(file ? "ontology.test" : "ontology.create")}</h2>
      <button type="button" aria-label={t("common.close")} className="cursor-pointer rounded p-1 hover:bg-gray-500/15" onClick={close}><X size={18}/></button>
    </header>
    <div className="ontology-panel p-5 text-sm">
    {file ? <button disabled={!chat.openFile} onClick={() => { chat.openFile?.(file); close(); }}>{file.path}</button>
      : <>
        {!content && <button onClick={() => { chat.draft(); close(); }}>{t("ontology.ai")}</button>}
        <label>{t("ontology.schema")}
          <textarea rows={9} spellCheck={false} value={raw} onChange={e => editRule(e.currentTarget.value)} />
        </label>
      </>}
    {!checked.ok ? <div role="alert"><b>{t("ontology.invalid")}</b><Issues items={checked.issues} /></div>
      : <>
        <div className="ontology-toolbar">
          <strong className="ontology-entailed">✓ {t("ontology.valid")}{checked.summary.title && " · " + checked.summary.title}</strong>
          {file && selected && <span>✓ {t("ontology.inUse")}</span>}
        </div>
        <Issues items={checked.lint} />
        {graph && <details open><summary>{t("ontology.graph")} ({checked.summary.concepts.length})</summary>
          <OntologyGraph model={graph} />
          <OntologyComments key={raw} model={graph} raw={raw} file={!!file} onChange={updateComments} />
        </details>}
        <details open>
          <summary>{t("ontology.test")}</summary>
          <div className="ontology-toolbar">
            <button className="ontology-primary" onClick={run}>{t("ontology.run")}</button>
            {facts !== initial && <button onClick={() => editFacts(initial)}>{t("ontology.reset")}</button>}
            <small>{t(file && initial !== starter ? "ontology.loaded" : "ontology.local")}</small>
          </div>
          {result && <div className="ontology-card" aria-live="polite"><OntologyResult result={result} /></div>}
          <div className="ontology-fields">{checked.summary.properties.map(prop => <code key={prop.name}>{prop.name} ({prop.type}) </code>)}</div>
          <label>{t("ontology.facts")}
            <textarea rows={7} spellCheck={false} value={facts} onChange={e => editFacts(e.currentTarget.value)} />
          </label>
          {!file && <small>{t("ontology.saveTest")}</small>}
        </details>
        {!file && <label>{t("ontology.path")}<input type="text" value={path} onChange={e => setPath(e.currentTarget.value)} /></label>}
        {!file && <button className="ontology-primary" disabled={busy} onClick={() => void save()}>{t("ontology.save")}</button>}
        {file && !selected &&
          <button className="ontology-primary" onClick={() => { chat.select(file); close(); }}>{t("ontology.use")}</button>}
      </>}
    {error && <div role="alert" className="ontology-issue">{error}</div>}
  </div></dialog>;
}
