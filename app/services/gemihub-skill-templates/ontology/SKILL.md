# Standalone ontology
1. Extract only rules supplied by the user or the chosen source. Ask about ambiguous boundaries. Preserve source references when available. Do not invent facts or sources.
2. Draft onto-schema/1 JSON. Use validate_ontology with ontology (JSON string) and no bundleId. Correct errors and review warnings.
3. Test representative and boundary cases by passing facts (JSON string with individuals and their types and values) to validate_ontology. Check the test results against the expected outcomes. Report missing information.
4. Offer the validated Markdown document as a standalone note with type: Ontology frontmatter. The user can save and select it from the validation card. Only write or edit notes when requested and permitted. No index.md is needed.
5. Use describe_ontology and classify_with_ontology with ontologyId for selected standalone files. Keep unknown distinct from refuted.
