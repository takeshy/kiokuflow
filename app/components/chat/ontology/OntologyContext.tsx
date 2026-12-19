import { createContext, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "~/i18n/context";
import { activeProjectMountKey } from "~/services/indexeddb-cache";
import { subscribeLocalFileChanges } from "~/services/local-file-events";
import { isOntologyCandidate } from "~/services/chat-file-paths";
import { listKnowledgeFiles } from "~/services/okf-loader";
import {
  readOntologyFile, type OntologyFile, type OntologyAction, type OntologyWorkspace,
} from "~/services/ontology-files";

const OntologyDialog = lazy(() => import("./OntologyDialog"));

export interface OntologyPanelState {
  file?: OntologyFile;
  content?: string;
  suggestedPath?: string;
}

export interface OntologyChat {
  files: OntologyFile[];
  active?: OntologyFile;
  workspace: OntologyWorkspace;
  error: string;
  select(file: OntologyFile): void;
  remove(file: OntologyFile): void;
  inspect(file: OntologyFile, action?: OntologyAction): Promise<void>;
  create(content?: string, suggestedPath?: string): void;
  draft(source?: { path: string; content: string }): void;
  openFile?(file: OntologyFile): void;
}

export const OntologyContext = createContext<OntologyChat | null>(null);

export function useOntologyChat(
  workspace: OntologyWorkspace,
  active: OntologyFile | undefined,
  draft: OntologyChat["draft"],
  openFile?: OntologyChat["openFile"],
) {
  const { t } = useI18n();
  const [files, setFiles] = useState<OntologyFile[]>([]);
  const [panel, setPanel] = useState<OntologyPanelState>();
  const [error, setError] = useState("");
  const generation = useRef(0);
  const { rootFolderId, mount, secretFolder } = workspace;
  const clear = useCallback(() => {
    generation.current++;
    setFiles([]);
    setPanel(undefined);
    setError("");
  }, []);
  useEffect(clear, [clear, rootFolderId, mount, secretFolder]);

  useEffect(() => {
    if (!files.length) return;
    let cancelled = false;
    const unsubscribe = subscribeLocalFileChanges(window, async () => {
      const refs = await listKnowledgeFiles("", path => isOntologyCandidate(path, secretFolder));
      if (cancelled || activeProjectMountKey() !== mount) return;
      setFiles(selected => selected.flatMap(file => {
        const next = refs.find(ref => ref.fileId === file.fileId)
          ?? (file.fileId.startsWith("new:") && refs.find(ref => ref.path === file.path));
        return next ? [{ ...file, ...next }] : [];
      }));
    });
    return () => { cancelled = true; unsubscribe(); };
  }, [files.length, mount, secretFolder]);

  function select(file: OntologyFile) {
    const { fileId, path, title } = file;
    setFiles(prev => prev.some(f => f.path === path) ? prev : [...prev, { fileId, path, title }]);
    setError("");
  }

  const chat: OntologyChat = {
    files, active, workspace, error, select, draft, openFile,
    remove: file => setFiles(prev => prev.filter(f => f.path !== file.path)),
    async inspect(file, action = "test") {
      const current = generation.current;
      setError("");
      try {
        const [note, { validateOntology }] = await Promise.all([readOntologyFile(file, secretFolder), import("onto-ts")]);
        if (current !== generation.current || activeProjectMountKey() !== mount) return;
        if (!note) return setError(t("ontology.error"));
        if (action === "generate") draft(note);
        else if (action === "use" && validateOntology(note.content).ok) select(note);
        else setPanel({ file: { ...file, fileId: note.fileId }, content: note.content });
      } catch {
        if (current === generation.current) setError(t("ontology.error"));
      }
    },
    create(content, suggestedPath) {
      setError("");
      setPanel({ content, suggestedPath });
    },
  };
  const dialog = panel && (
    <Suspense fallback={<div role="status">{t("ontology.busy")}</div>}>
      <OntologyDialog chat={chat} {...panel} close={() => setPanel(undefined)} />
    </Suspense>
  );
  return { chat, clear, dialog };
}
