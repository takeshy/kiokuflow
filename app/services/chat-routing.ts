import type { Message } from "~/types/chat";

export const MAX_ROUTING_CANDIDATES = 200;

interface Candidate {
  kind: "skill" | "server" | "knowledge";
  id: string;
  name: string;
  description: string;
}

export async function chooseChatAdditions(candidates: Candidate[], history: Message[], signal: AbortSignal): Promise<Candidate[]> {
  const eligible = candidates.filter(candidate =>
    typeof candidate.name === "string" && candidate.name.trim() &&
    typeof candidate.description === "string"
  ).slice(0, MAX_ROUTING_CANDIDATES);
  if (!eligible.length) return [];
  const conversation = history.slice(-3).map((message, index, recent) => {
    const { role, attachments } = message;
    const content = message.draftContent ?? message.content;
    return {
      role, content: index === recent.length - 1 ? content.slice(0, 16000) : content.slice(-1000),
      attachments: attachments?.map(file => ({ name: file.name, type: file.type })),
    };
  });
  const catalog = eligible.map(({ kind, name, description }) => ({
    kind, name: name.slice(0, 1024), description: description.slice(0, 500),
  }));
  try {
    const response = await fetch("/api/chat/routing", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ conversation, catalog }),
    });
    if (!response.ok) return [];
    const { selected } = await response.json() as { selected: number[] };
    return eligible.filter((_, i) => selected.includes(i));
  } catch {
    signal.throwIfAborted();
    return [];
  }
}
