import type { SyncMeta } from "./sync-diff";

export const MAX_RESOLUTIONS = 50;
// After the confirmation window, unconfirmed copies remain ordinary backups.
export const HISTORY_RESULT_TTL_MS = 15 * 60_000;

export interface ConflictChoice {
  fileId: string;
  choice: "local" | "remote";
  merge?: { local: string; remote: string; content: string; fileName: string };
  isEditDelete?: boolean;
  remoteChecksum?: string;
}

export interface ResolutionRequest extends ConflictChoice {
  fileName?: string;
  localContent?: string;
  encoding?: "base64";
}

export interface ResolutionContent {
  content: string;
  encoding?: "base64";
}

export interface ResolutionResult {
  fileId: string;
  ok: boolean;
  // Absent when accepting a deletion. A recreated file gets a new Drive id.
  file?: {
    fileId: string;
    fileName: string;
    md5Checksum: string;
    modifiedTime: string;
    content?: string;
    encoding?: "base64";
  };
  backup?: ResolutionContent & { fileId: string; fileName: string };
}

export interface ResolutionResponse {
  historyJobId?: string;
  results: ResolutionResult[];
  remoteMeta: SyncMeta | null;
}
