---
type: Feature
title: Ontologies
description: Create, test and query rule definitions in standalone notes and OKF bundles.
---

# Ontologies

An ontology defines concepts and the conditions that determine membership. kiokuflow uses `onto-ts` in your browser to evaluate the rules. A positive result is **Applies** (`entailed`), a negative result is **Does not apply** (`refuted`), and missing evidence can leave a result **Unknown** (`unknown`).

## Try a rule without AI

1. Open **Knowledge +** in chat and choose **Try the member discount example**. You can also use the [English](../examples/member-discount.md) or [Japanese](../examples/member-discount-ja.md) Markdown file.
2. Expand **Concepts and relationships** to inspect the order total and buyer requirements. A qualifying order must total at least 3,000 and have a buyer with active membership and at least five purchases.
3. Click **Run locally**. All five checks should match. Open **Results and explanations** to see which facts are missing for `ren`.
4. Change `orderB` from 2999 to 3000 in **Test data (JSON)** and run again. Only that check should now disagree with its expected result. Use **Reset to defaults** to restore the test.

Local tests run without a model or API key. Editing test inputs for a saved file does not change the file. **Edit comments** lets you save notes on the ontology and its concepts as `rdfs:comment` annotations. Comments do not change the rules.

## Use in chat

Open **Knowledge + → Ontologies** to select one or more notes. A Markdown note with `type: Ontology` in YAML frontmatter is discovered automatically. The picker also suggests JSON-LD files, files named `ontology.md` or `*.ontology.md`, and notes under `Ontologies/`. Use **Choose another file** for other cached Markdown, JSON-LD or JSON files. Click a selected name to inspect the definition and tests. You can also open the **Ontologies** submenu from a file’s context menu to test the file, select it in chat or draft rules from its contents. Standalone selections are cleared when changing chats.

With a tool-capable model, ask a question such as “Aki has active membership, five purchases and an order total of 4,500. Does the discount apply?” The chat model can call `describe_ontology` to discover concept and property names, then `classify_with_ontology` to test the facts. The model receives the selected paths and tool results, including explanations and source references. Each call uses one selected `ontologyId` or one active `bundleId`.

## Create a note

Choose **Knowledge + → Create an ontology**. Paste OWL as JSON-LD or a Markdown document with a `jsonld` code block. An optional separate `json` block holds test data with `individuals` and an optional `expected` map. Enter a new Markdown path and choose **Save and use in chat**. The local cache and edit history are updated. Use Push to sync your changes.

To draft with a model, click **Draft with AI** to enable the built-in `ontology` skill. Describe the rules, including boundaries and missing values. For example, ask for free shipping starting at 5,000, with tests at 4,999, 5,000 and an unknown total. The `validate_ontology` tool converts the compact `onto-schema/1` draft to JSON-LD. Review warnings and test results, then choose **Review and save**. Drafting and validation do not save a file automatically.

## Use OKF sources

Select an [OKF bundle](../references/OKF.md) in **Knowledge + → OKF**. If `ontology.md` is next to its `index.md`, the chat can use it immediately. To create one, enable the built-in `okf-ontology` skill, ask the model to extract rules with citations and boundary tests, and review the suggested path before saving. The bundle index stays in the prompt and the browser reads the complete ontology on demand.
