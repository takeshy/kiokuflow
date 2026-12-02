import assert from "node:assert/strict";
import test from "node:test";
import { formatSelectionQuote, hasSelectionQuote, resolveOutsideSelectionQuotes } from "./selection-quote";

test("keeps references literal in multiple excerpts while resolving the question", async () => {
  const first = formatSelectionQuote("Notes/A.md", "text", "{content}\r\n\r\n> @B.pdf");
  const second = formatSelectionQuote("B.pdf", "page=2", "{selection}");
  assert.equal(first, "> [file: Notes/A.md]\n> {content}\n> \n> > @B.pdf");
  assert.equal(second, "> [file: B.pdf#page=2]\n> {selection}");
  const draft = `Compare @B.pdf\n\n${first}\n\n${second}\n\nExplain {selection}`;
  const resolved = await resolveOutsideSelectionQuotes(draft, async part =>
    part.replaceAll("@B.pdf", "attached PDF").replaceAll("{content}", "whole document").replaceAll("{selection}", "current selection"));
  assert.equal(resolved, `Compare attached PDF\n\n${first}\n\n${second}\n\nExplain current selection`);
  assert.equal(hasSelectionQuote(draft), true);
  assert.equal(hasSelectionQuote("Compare @B.pdf"), false);
});
