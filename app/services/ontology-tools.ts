// Adapted from obsidian-llm-hub-common. See THIRD_PARTY_NOTICES.md.
import type { ToolDefinition } from "~/types/settings";

/** Both selected notes and OKF bundles use the same reasoning engine. */
export const CLASSIFY_WITH_ONTOLOGY_TOOL_NAME = "classify_with_ontology";
export const DESCRIBE_ONTOLOGY_TOOL_NAME = "describe_ontology";
export const VALIDATE_ONTOLOGY_TOOL_NAME = "validate_ontology";

export const FACTS_FORMAT =
  'JSON string. Start with {"individuals":{"i1":{"values":{}}}}. ' +
  'Use ASCII IDs matching ^[A-Za-z0-9_][A-Za-z0-9_-]*$ everywhere, including references and optional top-level same/different arrays of ID pairs. ' +
  'Use only concept and property names from this ontology. Put known properties under values (or notValues), with a scalar or array. ' +
  'Object properties reference another individual by ID. Dates use YYYY-MM-DD. ' +
  'Omit closed unless all links are known. It is an array of object property names only. Never close data properties. ' +
  'types and notTypes are arrays of known facts. Never assert the conclusion being tested.';

export const DESCRIBE_ONTOLOGY_TOOL: ToolDefinition = {
  name: DESCRIBE_ONTOLOGY_TOOL_NAME,
  description:
    "List the concepts and properties (with types and labels) of a selected ontology (provide ontologyId for a standalone file or bundleId for OKF), so you can write facts for classify_with_ontology.",
  parameters: {
    type: "object",
    properties: {
      bundleId: { type: "string", description: "For OKF only, use the active bundleId" },
      ontologyId: { type: "string", description: "For standalone ontologies only, copy a selected ontologyId exactly" },
    },
  },
};

export const CLASSIFY_WITH_ONTOLOGY_TOOL: ToolDefinition = {
  name: CLASSIFY_WITH_ONTOLOGY_TOOL_NAME,
  description:
    "Judge facts against a selected ontology (provide ontologyId for a standalone file or bundleId for OKF). Returns, per individual and concept, entailed / refuted / unknown with an explanation, the cited sources, and for unknown results the missing facts that would decide them. Use it instead of applying the bundle's rules yourself; ask the user for the missing facts it reports.",
  parameters: {
    type: "object",
    properties: {
      bundleId: { type: "string", description: "For OKF only, use the active bundleId" },
      ontologyId: { type: "string", description: "For standalone ontologies only, copy a selected ontologyId exactly" },
      facts: { type: "string", description: FACTS_FORMAT },
      individuals: { type: "array", items: { type: "string" }, description: "Target IDs from facts.individuals. Keep related individuals in facts. Defaults to all IDs." },
      concepts: { type: "array", items: { type: "string" }, description: "Concept names to test for the target IDs. Defaults to all concepts in this ontology." },
    },
    required: ["facts"],
  },
};

export const VALIDATE_ONTOLOGY_TOOL: ToolDefinition = {
  name: VALIDATE_ONTOLOGY_TOOL_NAME,
  description:
    "Validate a compact ontology draft or JSON-LD and optionally test facts. Returns issues, warnings and a ready-to-save Markdown document containing OWL in JSON-LD. Save the returned document verbatim.",
  parameters: {
    type: "object",
    properties: {
      facts: { type: "string", description: "Optional test saved with this document. " + FACTS_FORMAT +
        ' Include expected results as a separate top-level map, e.g. "expected":{"i1":{"ConceptName":"unknown"}}. Values: entailed, refuted, unknown.' },
      ontology: { type: "string", description: "Use a compact onto-schema/1 JSON string for a new draft. Existing definitions can be JSON-LD or Markdown with a jsonld block." },
      bundleId: { type: "string", description: "Bundle the ontology is for; used to suggest where to save it" },
    },
    required: ["ontology"],
  },
};

export const ONTOLOGY_TOOLS: readonly ToolDefinition[] = [DESCRIBE_ONTOLOGY_TOOL, CLASSIFY_WITH_ONTOLOGY_TOOL, VALIDATE_ONTOLOGY_TOOL];

export function isOntologyToolName(name: string): boolean {
  return ONTOLOGY_TOOLS.some(tool => tool.name === name);
}

export interface OntologyToolContext {
  /** Bundles the conversation has open; others are refused. */
  activeBundleIds: readonly string[];
  /** Resolves only an explicitly selected file, never an arbitrary model-supplied path. */
  loadSelectedFile?(id: string): Promise<{ path: string; content: string } | null>;
  /** Read a bundle's ontology document. Null when the bundle has none. */
  loadOntology(bundleId: string): Promise<{ path: string; content: string } | null>;
  /** Suggested path for a new bundle ontology. */
  ontologyPath?(bundleId: string): string | null;
  /** Language for concept labels in results. */
  lang?: string | null;
}

/** Keep the inference engine out of the initial chat bundle. */
export async function runOntologyTool(name: string, args: Record<string, unknown>, ctx: OntologyToolContext) {
  const { executeOntologyTool } = await import("./ontology-engine");
  return executeOntologyTool(name, args, ctx);
}
