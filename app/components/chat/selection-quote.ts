const selectionQuote = /(^> \[file: [^\n]*\]\n(?:> [^\n]*(?:\n|$))+)/m;

export function formatSelectionQuote(path: string, anchor: string, text: string): string {
  const location = anchor === "text" ? path : `${path}#${anchor}`;
  const header = `> [file: ${location.replace(/[\r\n]+/g, " ")}]`;
  const lines = text.split(/\r\n?|\n/).map(line => `> ${line}`);
  return [header, ...lines].join("\n");
}

export function hasSelectionQuote(draft: string): boolean {
  return selectionQuote.test(draft);
}

// A document excerpt can itself contain {content}, {selection}, or @file
// examples. Only expand references in the user's question.
export async function resolveOutsideSelectionQuotes(
  draft: string,
  resolve: (part: string) => Promise<string>,
): Promise<string> {
  const parts = draft.split(selectionQuote);
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i]) parts[i] = await resolve(parts[i]);
  }
  return parts.join("");
}
