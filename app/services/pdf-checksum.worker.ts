import { md5Hash } from "kiokuflow-sync-core/hash";

// Hash the downloaded bytes off the UI thread. Cached remote metadata can
// describe an earlier revision when the user opens a file between syncs.
self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  try {
    self.postMessage(md5Hash(new Uint8Array(await data.arrayBuffer())));
  } catch {
    self.postMessage(null);
  }
};
