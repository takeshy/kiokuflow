## Draft for validate_ontology

Generate compact onto-schema/1 only as the tool argument. Use an absolute IRI prefix ending in # or /.
The tool converts the draft into an OWL graph in a jsonld block. Save its returned document exactly.
Use synthetic boundary cases in the facts argument of the final validation. Include a top-level "expected" map beside "individuals", e.g. {"individuals":{"i1":{"values":{}}},"expected":{"i1":{"SmallAsset":"unknown"}}}.
Choose entailed, refuted or unknown from the source before running the test. Check that each actual result matches the expected one. Investigate mismatches rather than copying actual results into expectations.
The returned document stores the test in a separate json block. Keep explanations in chat. Do not add prose, tables, diagrams, the compact draft, or another copy of the rules to the note.
Preserve user comments. Optional "comment" strings on the draft and on individual concepts become rdfs:comment in JSON-LD. Use them only for supplied context, never to restate conditions or to determine outcomes.

```json
{
  "format": "onto-schema/1",
  "prefix": "https://example.org/rules#",
  "title": "...",
  "sources": { "rule1": { "title": "...", "resource": "/sources/....md" } },
  "properties": {
    "acquisition_cost": { "type": "integer", "functional": true, "label": "取得価額（円）" },
    "acquired_on": { "type": "date", "functional": true, "label": "取得日" },
    "blue_return": { "type": "boolean", "functional": true, "label": "青色申告の承認" },
    "owner": { "functional": true, "label": "所有者" }
  },
  "concepts": {
    "Asset": { "label": "減価償却資産", "properties": ["acquisition_cost", "acquired_on", "owner"] },
    "SmallAsset": {
      "label": "少額の減価償却資産",
      "subClassOf": ["Asset"],
      "equivalentTo": [
        "Asset",
        { "op": "dataSome", "property": "acquisition_cost", "range": { "lt": 100000 }, "sources": ["rule1"] }
      ]
    }
  }
}
```

- **Concepts**: `equivalentTo` lists conditions that are together necessary and sufficient (all must hold; then the individual belongs). `subClassOf` lists parents and conditions that only follow from membership. A concept a user must declare (a taxpayer, an asset) has no `equivalentTo`.
- **Conditions** (`op`): `some` (a value of property is isA), `all` (every value is isA, or notA), `hasValue` (property has value: true/false, a number, a term), `union` / `intersection` / `not` (of: concepts or conditions), `min` / `max` / `exact` (count of values, optional isA), `dataSome` / `dataAll` (value range: gt, gte, lt, lte with integers, or "YYYY-MM-DD" dates; dataAll needs a functional property).
- **Thresholds**: "未満" is lt, "以下" is lte, "超" is gt, "以上" is gte. Date periods use gte and lte.
- **Yes/no facts** are boolean properties tested with hasValue true or false, so an unanswered question stays unknown instead of being guessed.
- **Choices** (rules saying a taxpayer may choose a treatment) become one concept per option ("...Option"), each defined by its conditions; mutually exclusive treatments use `not` of the other concept.
- **Sources**: every condition derived from a provision carries `sources` with the source ids, and `sources` defines each id with its title and resource path.
- **Out of scope**: sums across many items, computed amounts and date arithmetic. Model their result as a property the application provides (for example `used_this_year`), and explain this limitation.
- Names use letters, digits, _ and -. Give concepts and properties Japanese labels when the source is in Japanese.
