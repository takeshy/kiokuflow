// Adapted from obsidian-llm-hub-common. See THIRD_PARTY_NOTICES.md.
import { useMemo, useState } from "react";
import { validateOntology, type SchemaJSON } from "onto-ts";
import { useI18n } from "~/i18n/context";

interface Props {
  raw: string;
  model: SchemaJSON;
  file: boolean;
  onChange(raw: string): Promise<void>;
}

type Node = Record<string, unknown>;
const rdfs = "http://www.w3.org/2000/01/rdf-schema#";
const owl = "http://www.w3.org/2002/07/owl#";

/** Locate named nodes without serializing the rest of the graph through the schema model. */
function editableComments(raw: string, model: SchemaJSON, whole: string) {
  const doc = JSON.parse(raw);
  const graph: Node[] = Array.isArray(doc) ? doc : doc["@graph"];
  if (!Array.isArray(graph)) return null;
  const context = doc["@context"] ?? {};
  function expand(value: string) {
    const sep = value.indexOf(":");
    const prefix = context[sep < 0 ? "@vocab" : value.slice(0, sep)];
    const ns = typeof prefix === "string" ? prefix : prefix?.["@id"];
    return ns ? ns + value.slice(sep + 1) : value;
  }
  const predicate = expand("rdfs:comment") === rdfs + "comment" ? "rdfs:comment" : rdfs + "comment";
  const fields = [];
  let hasHeader = false;
  for (const node of graph) {
    const type = node["@type"];
    const kind = expand(String(Array.isArray(type) ? type[0] : type));
    if (kind !== owl + "Ontology" && kind !== owl + "Class") continue;
    if (kind === owl + "Ontology") hasHeader = true;
    const name = expand(String(node["@id"])).slice(model.prefix.length);
    const concept = kind === owl + "Class" ? model.concepts[name] : undefined;
    const key = Object.keys(node).find(k => expand(k) === rdfs + "comment") ?? predicate;
    fields.push({ node, key, label: concept ? concept.label ?? name : whole,
      value: (concept ? concept.comment : model.comment) ?? "" });
  }
  if (!hasHeader) {
    const node: Node = { "@id": model.prefix, "@type": owl + "Ontology" };
    fields.unshift({ node, key: predicate, label: whole, value: "" });
    graph.unshift(node);
  }
  if (fields.length !== Object.keys(model.concepts).length + 1) return null;
  return { doc, fields };
}

export function OntologyComments({ raw, model, file, onChange }: Props) {
  const { t } = useI18n();
  const whole = t("ontology.whole");
  const [values, setValues] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editor = useMemo(() => editableComments(raw, model, whole), [raw, model, whole]);
  if (!editor) return null;
  const { fields } = editor;
  if (!values) return <button type="button" onClick={() => setValues(fields.map(f => f.value))}>{t("ontology.editComments")}</button>;

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { doc, fields: updated } = editableComments(raw, model, whole)!;
      updated.forEach(({ node, key, value }, i) => {
        const text = values[i].trim();
        if (value === text) return;
        if (text) node[key] = text;
        else delete node[key];
      });
      const next = JSON.stringify(doc, null, 2).replace(/\n/g, raw.includes("\r\n") ? "\r\n" : "\n");
      if (!validateOntology(next).ok) throw new Error(t("ontology.invalid"));
      await onChange(next);
      setValues(null);
      setError("");
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  };
  return <div className="ontology-comment-editor">
    {fields.map((field, i) => <label key={i}>{field.label}
      <textarea rows={2} disabled={busy} value={values[i]} onInput={e => {
        const updated = [...values];
        updated[i] = e.currentTarget.value;
        setValues(updated);
      }} />
    </label>)}
    <div className="ontology-toolbar">
      <button className="ontology-primary" disabled={busy || fields.every((f, i) => values[i] === f.value)} onClick={() => void save()}>{t(file ? "ontology.saveComments" : "ontology.applyComments")}</button>
      <button disabled={busy} onClick={() => { setError(""); setValues(null); }}>{t("ontology.cancelComments")}</button>
    </div>
    {error && <div role="alert" className="ontology-issue">{error}</div>}
  </div>;
}
