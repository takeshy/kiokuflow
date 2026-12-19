// Adapted from obsidian-llm-hub-common. See THIRD_PARTY_NOTICES.md.
import {
  evaluateFacts,
  evaluateOntologyTest,
  extractOntologyFacts,
  extractOntologyJSON,
  ontologyDocument,
  schemaFromJSONLD,
  SchemaJSONError,
  summarizeOntology,
  validateOntology,
  type EvaluationResult,
  type OntologySummary,
  type OntologyTestJSON,
  type Schema,
} from "onto-ts";
import {
  CLASSIFY_WITH_ONTOLOGY_TOOL_NAME, DESCRIBE_ONTOLOGY_TOOL_NAME, VALIDATE_ONTOLOGY_TOOL_NAME,
  FACTS_FORMAT, type OntologyToolContext,
} from "./ontology-tools";

// Compiling an ontology is cheap but not free; chats call the tool repeatedly with the same document.
const compiled = new Map<string, Schema>();
const MAX_CACHED = 8;

function compile(content: string): Schema {
  const cached = compiled.get(content);
  if (cached) return cached;
  const json = /^\s*[[{]/.test(content) ? content : extractOntologyJSON(content);
  if (json === null) throw new SchemaJSONError([{ path: "$", message: "No JSON-LD definition found in the ontology document" }]);
  const schema = schemaFromJSONLD(json);
  if (compiled.size >= MAX_CACHED) compiled.delete(compiled.keys().next().value as string);
  compiled.set(content, schema);
  return schema;
}

function parseFacts(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch (error) {
    return { __error: `facts is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(v => typeof v === "string") && value.length > 0 ? value : undefined;
}

function allowedClosedProperties(properties: OntologySummary["properties"]): string[] {
  return properties.filter(p => p.type === "object").map(p => p.name);
}

// Preserve the engine's errors. Dropping an unfamiliar property or assertion can change the verdict.
function withFactGuidance(schema: Schema, result: EvaluationResult) {
  if (result.status !== "invalid_facts") return result;
  const { concepts, properties } = summarizeOntology(schema);
  return {
    ...result,
    retry: {
      instruction: "Fix the reported fields for this ontology only. Do not repeat unchanged input or invent missing facts.",
      factsFormat: FACTS_FORMAT,
      concepts: concepts.map(c => c.name),
      properties: Object.fromEntries(properties.map(p => [p.name, p.type])),
      allowedClosedProperties: allowedClosedProperties(properties),
    },
  };
}

async function loadSchema(ctx: OntologyToolContext, bundleId: unknown, ontologyId: unknown): Promise<{ schema: Schema; path: string } | { error: string; issues?: unknown }> {
  let doc;
  if (ontologyId != null) {
    if (bundleId != null) return { error: "Specify either ontologyId or bundleId, not both." };
    if (typeof ontologyId !== "string" || !(doc = await ctx.loadSelectedFile?.(ontologyId))) {
      return { error: "Ontology is not selected or no longer available." };
    }
  } else {
    if (typeof bundleId !== "string") return { error: "ontologyId or bundleId is required" };
    if (!ctx.activeBundleIds.includes(bundleId)) return { error: `OKF bundle is not active: bundleId=${bundleId}` };
    doc = await ctx.loadOntology(bundleId);
    if (!doc) return { error: `OKF bundle has no ontology (ontology.md): bundleId=${bundleId}. Answer from the bundle documents, or compile one with the okf-ontology skill.` };
  }
  try {
    return { schema: compile(doc.content), path: doc.path };
  } catch (error) {
    if (error instanceof SchemaJSONError) return { error: `Invalid ontology: ${doc.path}`, issues: error.issuesFor({ lang: ctx.lang ?? null }) };
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Run one of the ontology tools. Errors come back as `{ error }` results, never as exceptions. */
export async function executeOntologyTool(
  name: string,
  args: Record<string, unknown>,
  ctx: OntologyToolContext,
): Promise<Record<string, unknown>> {
  const lang = ctx.lang ?? null;
  if (name === VALIDATE_ONTOLOGY_TOOL_NAME) {
    if (typeof args.ontology !== "string" || !args.ontology.trim()) return { error: "ontology is required" };
    const result = validateOntology(args.ontology, { draft: true, lang });
    if (!result.ok) return { valid: false, issues: result.issues };
    const bundleId = typeof args.bundleId === "string" ? args.bundleId : null;
    const suggestedPath = bundleId !== null && ctx.activeBundleIds.includes(bundleId) ? ctx.ontologyPath?.(bundleId) ?? null : null;
    const input = args.facts ?? extractOntologyFacts(args.ontology);
    const facts = parseFacts(input);
    const test: EvaluationResult | undefined = facts && typeof facts === "object" && "__error" in facts
      ? { status: "invalid_facts", issues: [{ path: "$", message: String(facts.__error) }] }
      : input != null ? evaluateOntologyTest(result.schema, facts, { evidence: false, lang }) : undefined;
    return {
      valid: true,
      ...(test ? { test: withFactGuidance(result.schema, test) } : {}),
      warnings: result.lint,
      summary: result.summary,
      document: ontologyDocument(result.schema, test && test.status !== "invalid_facts" ? { facts: facts as OntologyTestJSON } : {}),
      ...(suggestedPath ? { suggestedPath } : {}),
    };
  }

  const loaded = await loadSchema(ctx, args.bundleId, args.ontologyId)
    .catch(() => ({ error: "Cannot read the selected ontology. Check the file and select it again." }));
  if ("error" in loaded) return loaded;
  if (name === DESCRIBE_ONTOLOGY_TOOL_NAME) {
    const summary = summarizeOntology(loaded.schema, lang);
    return {
      ontology: loaded.path, ...summary,
      factsFormat: FACTS_FORMAT, allowedClosedProperties: allowedClosedProperties(summary.properties),
    };
  }
  if (name === CLASSIFY_WITH_ONTOLOGY_TOOL_NAME) {
    const facts = parseFacts(args.facts);
    if (facts && typeof facts === "object" && "__error" in facts) return { error: (facts as { __error: string }).__error };
    const individuals = strings(args.individuals);
    const concepts = strings(args.concepts);
    const unknownConcepts = concepts?.filter(c => !loaded.schema.concepts.has(c)) ?? [];
    if (unknownConcepts.length > 0) {
      return { error: `Unknown concepts: ${unknownConcepts.join(", ")}`, concepts: [...loaded.schema.concepts.keys()] };
    }
    const result = evaluateFacts(loaded.schema, facts, {
      evidence: false,
      lang,
      ...(individuals ? { individuals } : {}),
      ...(concepts ? { concepts } : {}),
    });
    return { ontology: loaded.path, ...withFactGuidance(loaded.schema, result) };
  }
  return { error: `Unknown ontology tool: ${name}` };
}
