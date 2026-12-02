import type { Message } from "~/types/chat";

function historyStart(priorCount: number, limit?: number | null): number {
  return limit != null && Number.isSafeInteger(limit) && limit >= 0 ? Math.max(0, priorCount - limit) : 0;
}

export function lastRetainedFileId(prior: Message[], limit?: number | null): string | null {
  const start = historyStart(prior.length, limit);
  for (let i = prior.length - 1; i >= start; i--) {
    if (prior[i].role !== "user") continue;
    const match = prior[i].content.match(/\[Currently open file: .+?, fileId: (.+?)\]/);
    if (match) return match[1];
  }
  return null;
}

/** Only earlier attachments share the replay budget (base64 characters). */
export function chatRequestHistory(messages: Message[], limit?: number | null, budget = 4 * 1024 * 1024): Message[] {
  const history = messages.slice(historyStart(messages.length - 1, limit));
  const seen = new Map<string, Set<string>>();
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (!message.attachments?.length) continue;
    const current = index === history.length - 1;
    const attachments = message.attachments.filter(file => {
      const key = JSON.stringify([file.name, file.mimeType]);
      const contents = seen.get(key) ?? new Set<string>();
      if (!current && (contents.has(file.data) || file.data.length > budget)) return false;
      contents.add(file.data);
      seen.set(key, contents);
      if (!current) budget -= file.data.length;
      return true;
    });
    history[index] = { ...message, attachments };
  }
  return history;
}

export function chatContinuation(messages: Message[], limit?: number | null): string | undefined {
  const last = messages.at(-1);
  return limit == null && last?.role === "assistant" ? last.interactionId : undefined;
}
