import { useEffect, useState } from "react";
import { getCachedRemoteMeta } from "~/services/indexeddb-cache-drive";

export type MergeMode = "off" | "review" | "auto";

export function useMergeMode(project: boolean) {
  const [key, setKey] = useState("");
  const [mode, setMode] = useState<MergeMode>("review");
  useEffect(() => {
    if (project) return;
    let active = true;
    void getCachedRemoteMeta().then(meta => {
      if (!active || !meta?.rootFolderId) return;
      const name = "merge-mode:" + meta.rootFolderId;
      const saved = localStorage.getItem(name);
      setMode(saved === "off" || saved === "auto" ? saved : "review");
      setKey(name);
    }).catch(() => {});
    return () => { active = false; };
  }, [project]);
  return {
    mode: project || !key ? "off" : mode,
    ready: !!key && !project,
    changeMode(value: MergeMode) {
      localStorage.setItem(key, value);
      setMode(value);
    },
  };
}
