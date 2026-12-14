import { isDriveNotFoundError, type DriveFile } from "kiokuflow-sync-core/drive";
import { isGoogleWorkspaceMimeType, isSyncExcludedPath } from "kiokuflow-sync-core/paths";
import { getFileMetadata, listUserFiles } from "./google-drive.server";
import { parallelProcess } from "~/utils/parallel";

// A small push needs one parallel round of lookups. Larger batches share a
// paginated listing. Full Push also needs all paths to detect replacements.
const MAX_DIRECT_LOOKUPS = 5;

export async function readPushTargets(
  token: string, root: string, ids: string[], fullPush: boolean,
): Promise<DriveFile[]> {
  const unique = [...new Set(ids)];
  if (fullPush || unique.length > MAX_DIRECT_LOOKUPS) return listUserFiles(token, root);
  const files = await parallelProcess(unique, async id => {
    let file: DriveFile;
    try {
      file = await getFileMetadata(token, id);
    } catch (error) {
      if (isDriveNotFoundError(error)) return null;
      throw error;
    }
    if (file.id === id && file.trashed) return null;
    if (file.id !== id || !Array.isArray(file.parents) || !file.name || !file.mimeType) {
      throw new Error("Incomplete Drive metadata during push");
    }
    if (!file.parents.includes(root)
        || file.mimeType === "application/vnd.google-apps.folder"
        || isGoogleWorkspaceMimeType(file.mimeType) || isSyncExcludedPath(file.name)) return null;
    if (!file.md5Checksum && !file.modifiedTime) throw new Error("Missing Drive revision during push");
    return file;
  }, MAX_DIRECT_LOOKUPS);
  return files.filter(file => file !== null);
}
