import { diffLines, diffChars } from "diff";
import { mergeTimelineDay } from "./timeline-day-merge";
import { isEncryptedFile } from "./crypto-core";

export interface Fragment { base: string; local: string; remote: string }
type Edit = { start: number; end: number; text: string; local: boolean };

function manual(): never { throw new Error("Manual resolution required"); }

function edits(base: string, next: string, local: boolean, chars: boolean) {
  const changes = (chars ? diffChars(base, next, { maxEditLength: 1000 })
    : diffLines(base, next, { maxEditLength: 1000 })) ?? manual();
  let offset = 0;
  const result: Edit[] = [];
  for (const change of changes) {
    if (change.added || change.removed) {
      let edit = result.at(-1);
      if (!edit || edit.end !== offset) {
        edit = { start: offset, end: offset, text: "", local };
        result.push(edit);
      }
      if (change.added) edit.text += change.value;
      else edit.end += change.value.length;
    }
    if (!change.added) offset += change.value.length;
  }
  return result;
}

function apply(base: string, start: number, end: number, changes: Edit[]) {
  let output = "";
  for (const change of changes) {
    output += base.slice(start, change.start) + change.text;
    start = change.end;
  }
  return output + base.slice(start, end);
}

function changesFor({ base, local, remote }: Fragment, chars = false) {
  return [...edits(base, local, true, chars), ...edits(base, remote, false, chars)]
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

// Require exact agreement with independent insertions before unattended AI writes.
function verifiedAddition(part: Fragment, proposed: string) {
  const changes = changesFor(part, true);
  return changes.every((e, i) => e.start === e.end && e.start !== changes[i - 1]?.start)
    && apply(part.base, 0, part.base.length, changes) === proposed;
}

function mergeLines(base: string, local: string, remote: string, resolve: (part: Fragment) => string) {
  const changes = changesFor({ base, local, remote });
  let cursor = 0, output = "";
  for (let i = 0; i < changes.length;) {
    const first = changes[i++];
    const group = [first];
    let end = first.end;
    while (i < changes.length && (changes[i].start < end || changes[i].start === first.start)) {
      const edit = changes[i++];
      end = Math.max(end, edit.end);
      group.push(edit);
    }
    const start = first.start;
    output += base.slice(cursor, start);
    const before = base.slice(start, end);
    const left = apply(base, start, end, group.filter(e => e.local));
    const right = apply(base, start, end, group.filter(e => !e.local));
    if (left === right || right === before) output += left;
    else if (left === before) output += right;
    else {
      if (![before, left, right].every(s => s.trim())) manual();
      output += resolve({ base: before, local: left, remote: right });
    }
    cursor = end;
  }
  return output + base.slice(cursor);
}

function split(text: string) {
  if (isEncryptedFile(text) || text.includes("\0") || text.length > 500_000) manual();
  const prefix = /^---[ \t]*\r?\n/.test(text)
    ? text.match(/^---[ \t]*\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m)?.[0] ?? manual() : "";
  return { prefix, body: text.slice(prefix.length) };
}

export async function proposeMarkdownMerge(input: Fragment, generate: (part: Fragment) => Promise<string>) {
  const versions = [input.base, input.local, input.remote].map(split);
  const [base, local, remote] = versions;
  const timeline = versions.some(v => /^source:\s*["']?timeline:/mi.test(v.prefix)
    || /^\d{4}-\d\d-\d\dT[^\n]+Z\r?\nid:/m.test(v.body));
  const render = (resolve: (part: Fragment) => string) => {
    if (timeline) return mergeTimelineDay(input.base, input.local, input.remote,
      (b, l, r) => mergeLines(b, l, r, resolve)) ?? manual();
    if (local.prefix !== remote.prefix && local.prefix !== base.prefix && remote.prefix !== base.prefix) manual();
    const prefix = local.prefix === base.prefix ? remote.prefix : local.prefix;
    const merged = prefix + mergeLines(base.body, local.body, remote.body, resolve);
    if (split(merged).prefix !== prefix) manual();
    return merged;
  };
  // Preflight the entire document before sending any text.
  const parts: Fragment[] = [];
  const unsafe = /^(?:---|[<>]{7}|={7}|~~~|\x60{3})/m;
  render(part => {
    if (parts.length >= 8 || JSON.stringify(part).length > 16000 ||
      Object.values(part).some(s => unsafe.test(s))) manual();
    parts.push(part);
    return part.local;
  });
  const answers: string[] = [];
  let automatic = true;
  for (const part of parts) {
    const answer = await generate(part);
    if (typeof answer !== "string" || !answer.trim() || answer.length > 16000 ||
        unsafe.test(answer) || answer.includes("\0")) manual();
    const value = answer.trimEnd().replace(/\r?\n/g, part.local.includes("\r\n") ? "\r\n" : "\n")
      + (part.local.match(/\r?\n$/)?.[0] ?? "");
    if (value === part.local || value === part.remote || value === part.base) manual();
    automatic &&= verifiedAddition(part, value);
    answers.push(value);
  }
  const content = render(() => answers.shift() ?? manual());
  if (!content.trim() || answers.length) manual();
  return { content, automatic };
}
