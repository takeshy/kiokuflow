import { parseMemoFile } from "../dashboard/memo/memoTimeline";

function splitDay(text: string) {
  const normalized = text.replace(/\r\n?/g, "\n");
  const header = normalized.match(/^---\n[\s\S]*?\n---(?:\n|$)/)?.[0].trimEnd() ?? "";
  if (!header && normalized.startsWith("---\n")) return null;
  const blocks = new Map<string, string>();
  for (const entry of parseMemoFile(normalized).entries) {
    if (!entry.parsed || blocks.has(entry.id)) return null;
    blocks.set(entry.id, entry.raw);
  }
  return { header, blocks };
}

/** Merge independently changed posts, including physical removals. Keep the
 * original Markdown blocks so unknown metadata and legacy formatting survive. */
export function mergeTimelineDay(base: string, local: string, remote: string,
  mergeBody?: (base: string, local: string, remote: string) => string,
): string | null {
  if (remote === base || local === remote) return local;
  if (local === base) return remote;
  const before = splitDay(base);
  const ours = splitDay(local);
  const theirs = splitDay(remote);
  if (!before || !ours || !theirs) return null;
  if (ours.header !== theirs.header && ours.header !== before.header && theirs.header !== before.header) return null;
  const header = ours.header === before.header ? theirs.header : ours.header;
  const blocks: string[] = [];
  for (const id of new Set([...theirs.blocks.keys(), ...ours.blocks.keys()])) {
    const original = before.blocks.get(id);
    const left = ours.blocks.get(id);
    const right = theirs.blocks.get(id);
    if (left !== right && left !== original && right !== original) {
      if (!mergeBody || !original || !left || !right) return null;
      const entries = [original, left, right].map(raw => parseMemoFile(raw).entries[0]);
      const prefixes = entries.map(e => e.raw.slice(0, e.raw.length - e.body.length));
      if (entries.some(e => !e.body) || new Set(prefixes).size !== 1) return null;
      const body = mergeBody(entries[0].body, entries[1].body, entries[2].body);
      const block = prefixes[0] + body;
      const parsed = parseMemoFile(block).entries;
      if (parsed.length !== 1 || parsed[0].id !== id || parsed[0].body !== body) return null;
      blocks.push(block);
      continue;
    }
    const selected = left === original ? right : left;
    if (selected !== undefined) blocks.push(selected);
  }
  const text = [header, blocks.join("\n\n---\n\n")].filter(Boolean).join("\n\n");
  return text ? text + "\n" : "";
}
