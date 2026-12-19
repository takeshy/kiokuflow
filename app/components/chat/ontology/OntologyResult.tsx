// Adapted from obsidian-llm-hub-common. See THIRD_PARTY_NOTICES.md.
import { useContext } from "react";
import type { evaluateOntologyTest, OntologyCheck, SchemaJSONIssue } from "onto-ts";
import type { ToolCall, ToolResult } from "~/types/chat";
import { OntologyContext } from "./OntologyContext";
import { useI18n } from "~/i18n/context";

type EvaluationResult = ReturnType<typeof evaluateOntologyTest>;

export function Issues({ items }: { items: readonly SchemaJSONIssue[] }) {
  return <>{items.map(({ path, message }, i) =>
    <div className="ontology-issue" key={i}><code>{path}</code> {message}</div>)}</>;
}

export function OntologyResult({ result }: { result: EvaluationResult }) {
  const { t } = useI18n();
  if (result.status === "invalid_facts") return <><strong>{t("ontology.invalid_facts")}</strong><Issues items={result.issues} /></>;
  if (result.status === "inconsistent") return <><strong>{t("ontology.inconsistent")}</strong>
    {result.conflicts.map((conflict, i) => <p key={i}>{conflict.explanation || conflict.message}</p>)}</>;
  if (!result.individuals.length) return <p>{t("ontology.empty")}</p>;
  const reports = result.individuals.map(item => <section key={item.individual}>
    <strong>{item.individual}</strong>
    {Object.entries(item.values).map(([name, values]) =>
      <div key={name} className="ontology-value">{name} · {values.join(", ")}</div>)}
    {item.concepts.map(c => <details key={c.concept}>
      <summary><span className={"ontology-" + c.status}>{t(`ontology.${c.status}`)}</span> {c.label || c.concept}</summary>
      <div>{c.explanation}</div>
      {!!c.missing?.length && <><strong>{t("ontology.missing")}</strong>
        <ul>{c.missing.map((m, i) => <li key={i}>{m.message}</li>)}</ul></>}
      {c.citations.map(source => <div key={source.id}>{t("ontology.source")} · {source.title || source.id} {source.resource}</div>)}
    </details>)}
  </section>);
  if (!Array.isArray(result.checks) || !result.checks.length) return <>{reports}</>;
  return <><Comparisons checks={result.checks} />
    <details><summary>{t("ontology.details")}</summary>{reports}</details></>;
}

function Comparisons({ checks }: { checks: readonly OntologyCheck[] }) {
  const { t } = useI18n();
  const passed = checks.filter(c => c.actual === c.expected).length;
  return <div className="ontology-comparison">
    <strong className={passed === checks.length ? "ontology-entailed" : "ontology-refuted"}>
      {t("ontology.matched").replace("{{passed}}", String(passed)).replace("{{total}}", String(checks.length))}
    </strong>
    <table>
      <thead><tr><th>{t("ontology.target")}</th><th>{t("ontology.expected")}</th><th>{t("ontology.actual")}</th></tr></thead>
      <tbody>{checks.map((c, i) => {
        const match = c.expected === c.actual;
        return <tr key={i}>
          <th scope="row">{c.individual}<small>{c.label}</small></th>
          <td>{t(`ontology.${c.expected}`)}</td>
          <td className={match ? "ontology-entailed" : "ontology-refuted"}>
            <span aria-label={t(match ? "ontology.pass" : "ontology.fail")}>{match ? "✓" : "✗"}</span> {t(`ontology.${c.actual}`)}
          </td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export function OntologyCards({ calls, results }: { calls: ToolCall[]; results: ToolResult[] }) {
  const { t } = useI18n();
  const chat = useContext(OntologyContext);
  // Gemini can reuse the tool name as id across several rounds in one message.
  const offsets = new Map<string, number>();
  return <>{calls.map((call, index) => {
    if (call.name !== "classify_with_ontology" && call.name !== "validate_ontology") return null;
    const offset = offsets.get(call.id) ?? 0;
    offsets.set(call.id, offset + 1);
    let data = results.filter(r => r.toolCallId === call.id)[offset]?.result;
    if (typeof data === "string") {
      try { data = JSON.parse(data); } catch { return null; }
    }
    if (!data || typeof data !== "object") return null;
    const record = data as Record<string, unknown>;
    const draft = call.name === "validate_ontology";
    const result = (draft ? record.test : record) as EvaluationResult | undefined;
    const complete = result?.status === "ok" ? Array.isArray(result.individuals)
      : result?.status === "invalid_facts" ? Array.isArray(result.issues)
      : result?.status === "inconsistent" && Array.isArray(result.conflicts);
    const file = chat?.files.find(f => f.path === call.args.ontologyId);
    return <div key={index} className="ontology-card mb-2">
      <strong>{t(draft ? "ontology.validate" : "ontology.result")}{typeof record.ontology === "string" && " · " + record.ontology}</strong>
      {record.error != null && <div className="ontology-issue">{String(record.error)}</div>}
      {(draft || record.error != null) && Array.isArray(record.issues) && <Issues items={record.issues} />}
      {draft && record.valid === true && <div className="ontology-entailed">✓ {t("ontology.valid")}</div>}
      {draft && Array.isArray(record.warnings) && <Issues items={record.warnings} />}
      {complete && result && <OntologyResult result={result} />}
      {chat && file && <button onClick={() => void chat?.inspect(file)}>{t("ontology.open")}</button>}
      {chat && draft && typeof record.document === "string" &&
        <button onClick={() => chat.create(String(record.document), typeof record.suggestedPath === "string" ? record.suggestedPath : undefined)}>{t("ontology.draft")}</button>}
    </div>;
  })}</>;
}
