import { fileToBase64 } from "~/utils/file-bytes";
import { base64ToBytes } from "~/utils/media-utils";

/** Strings are the sync/legacy API representation. Persist binary bytes once. */
export type BlobRecord<T> = Omit<T, "content" | "encoding"> & {
  encoding: "blob";
  content: Blob;
  binaryVersion: string;
};

type StringRecord = {
  content: string;
  encoding?: "base64" | "utf-8";
  binaryVersion?: string;
  contentType?: string;
  syncedContent?: string;
  rawContentBase64?: string;
};

export function asBlobRecord<T extends StringRecord>(file: T | BlobRecord<T>): T | BlobRecord<T> {
  if (file.encoding !== "base64") return file;
  const bytes = base64ToBytes(file.content);
  const blob = new Blob([bytes], { type: file.contentType });
  const record: BlobRecord<T> = { ...file, ...blobContent(blob) };
  // These fields preserve original bytes and sync baselines for text only.
  delete record.rawContentBase64;
  delete record.syncedContent;
  return record;
}

export async function asStringRecord<T extends StringRecord>(file: T | BlobRecord<T>): Promise<T> {
  if (file.encoding !== "blob") return file;
  return { ...file, content: await fileToBase64(file.content), encoding: "base64" } as T;
}

// A Blob read back from IndexedDB has a new JS identity. Compare the version
// inside the write transaction without waiting for an asynchronous byte read.
export function sameCachedContent(
  current: { encoding?: string; content: string | Blob; binaryVersion?: string },
  snapshot?: StringRecord,
): boolean {
  if (current.encoding === "blob") return !!current.binaryVersion && current.binaryVersion === snapshot?.binaryVersion;
  return current.content === snapshot?.content && current.encoding === snapshot?.encoding;
}

export function blobContent(content: Blob) {
  return { encoding: "blob" as const, content, binaryVersion: crypto.randomUUID() };
}
