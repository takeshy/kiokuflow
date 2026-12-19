// Adapted from obsidian-llm-hub-common. See THIRD_PARTY_NOTICES.md.
import { useState } from "react";
import type { FillerJSON, SchemaJSON } from "onto-ts";
import { useI18n } from "~/i18n/context";

const symbols: Record<string, string> = { lt: "<", lte: "≤", gt: ">", gte: "≥", length: "=", minLength: "≥", maxLength: "≤" };

/** Render the same parsed class expressions used for inference. Named links stop recursion at cycles. */
export function OntologyGraph({ model }: { model: SchemaJSON }) {
  const { t } = useI18n();
  const [focus, setFocus] = useState("");
  const names = Object.keys(model.concepts);
  const active = names.includes(focus) ? focus : "";
  const compact = names.length <= 5;
  const label = (name: string) => model.concepts[name]?.label ?? name;
  const reference = (name: string) => !compact && names.includes(name)
    ? <button type="button" onClick={() => setFocus(name)}>{label(name)}</button>
    : <strong className="ontology-ref" title={name}>{label(name)}</strong>;

  function branch(rule: FillerJSON, key: number): React.JSX.Element {
    if (typeof rule === "string") return <li key={key}><div>{reference(rule)}</div></li>;
    if ("of" in rule) {
      const children = rule.op === "not" ? [rule.of] : rule.of;
      return <li key={key}><div>{t(`ontology.${rule.op}`)}</div><ul>{children.map(branch)}</ul></li>;
    }
    const prop = model.properties?.[rule.property];
    const target = "isA" in rule ? rule.isA : undefined;
    const count = "count" in rule ? (/min/i.test(rule.op) ? "≥ " : /max/i.test(rule.op) ? "≤ " : "= ") + rule.count : null;
    const quantifier = (rule.op === "all" || rule.op === "dataAll") ? t("ontology.every")
      : (rule.op === "some" || rule.op === "dataSome") && !prop?.functional ? t("ontology.some") : "";
    return <li key={key}>
      <div>
        <span title={rule.property}>{prop?.label ?? rule.property}</span>
        {quantifier && <small>{quantifier}</small>}
        {count && <b>{t("ontology.count")} {count}</b>}
        {"range" in rule && Object.entries(rule.range).map(([op, value]) =>
          <b key={op}>{/length/i.test(op) && t("ontology.length") + " "}{symbols[op]} {String(value)}</b>)}
        {"value" in rule && <b>= {JSON.stringify(rule.value)}{rule.includeNarrower && " " + t("ontology.narrower")}</b>}
        {"notA" in rule && <>{t("ontology.not")} {reference(rule.notA)}</>}
        {typeof target === "string" && <>→ {reference(target)}</>}
      </div>
      {target && typeof target !== "string" && <ul>{branch(target, 0)}</ul>}
    </li>;
  }

  return <div className="ontology-graph">
    {model.comment && <p className="ontology-comment">{model.comment}</p>}
    {!compact && <select value={active} aria-label={t("ontology.graph")} onChange={e => setFocus(e.currentTarget.value)}>
      <option value="">{t("ontology.all")}</option>
      {names.map(name => <option key={name} value={name}>{label(name)}</option>)}
    </select>}
    {Object.entries(model.concepts).map(([name, concept]) => {
      if (active && active !== name) return null;
      const definition = concept.equivalentTo ?? [];
      const parents = (concept.subClassOf ?? []).map(p => typeof p === "object" && "parent" in p ? p.parent : p);
      return <details key={name} open={compact || active === name}>
        <summary><strong>{label(name)}</strong>{concept.label && <small>{name}</small>}</summary>
        {concept.comment && <p className="ontology-comment">{concept.comment}</p>}
        {concept.definition && <p>{concept.definition}</p>}
        {!!definition.length && <>
          <div className="ontology-connector">{t(definition.length > 1 ? "ontology.intersection" : "ontology.conditions")}</div>
          <ul>{definition.map(branch)}</ul>
        </>}
        {!!parents.length && <>
          <div className="ontology-connector">{t("ontology.necessary")}</div>
          <ul>{parents.map(branch)}</ul>
        </>}
        {!!concept.disjointWith?.length && <ul>{concept.disjointWith.map((other, i) =>
          <li key={i}><div>{t("ontology.excludes")} {reference(typeof other === "string" ? other : other.concept)}</div></li>)}</ul>}
        {!!concept.properties?.length && <ul>{concept.properties.map(prop => {
          const spec = model.properties?.[prop];
          return <li key={prop}><div>{spec?.label ?? prop} → {spec?.range ? reference(spec.range) : spec?.type ?? "object"}</div></li>;
        })}</ul>}
      </details>;
    })}
  </div>;
}
