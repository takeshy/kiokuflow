import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { recordUploads } from "./upload-cache";
import { getCachedFile, getLocalSyncMeta, setCachedFile, setLocalSyncMeta } from "./indexeddb-cache-drive";

test("large text and binary uploads track size without reading bytes or leaving stale content", async () => {
  await setLocalSyncMeta({ id: "current", lastUpdatedAt: "", files: {} });
  await setCachedFile({ fileId: "old", fileName: "large.pdf", md5Checksum: "old", modifiedTime: "", content: "stale", cachedAt: 1 });
  const uploads = [["old", "large.pdf"], ["new", "large.txt"]].map(([id, name]) => ({
    file: { size: 20 * 1024 ** 2 + 1, text: () => assert.fail("large file read") } as unknown as File,
    uploaded: { id, name, md5Checksum: "new" },
  }));
  await recordUploads(uploads, null);
  const meta = await getLocalSyncMeta();
  for (const { uploaded } of uploads) {
    assert.equal(await getCachedFile(uploaded.id), undefined);
    assert.equal(meta?.files[uploaded.id]?.size, "20971521");
    assert.equal(meta?.files[uploaded.id]?.md5Checksum, "new");
    assert.equal(meta?.files[uploaded.id]?.name, uploaded.name);
  }
});
