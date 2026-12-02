// The main viewer and multiple dashboard widgets can all edit the same file.
// Read each editor at write time, before its debounced cache save has run.
type DraftCheck = (saved: string) => boolean;
const openDrafts = new Map<string, Set<DraftCheck>>();

export function registerMarkdownDraft(fileId: string, matchesSaved: DraftCheck): () => void {
  const editors = openDrafts.get(fileId) ?? new Set<DraftCheck>();
  editors.add(matchesSaved);
  openDrafts.set(fileId, editors);
  return () => {
    editors.delete(matchesSaved);
    if (!editors.size) openDrafts.delete(fileId);
  };
}

export function assertMarkdownDraftsSaved(fileId: string, saved: string): void {
  for (const matchesSaved of openDrafts.get(fileId) ?? []) {
    if (!matchesSaved(saved)) throw new Error("Save the open note before appending.");
  }
}
