async function getDownloadToken(signal?: AbortSignal): Promise<string> {
  const tokenResponse = await fetch("/api/google/picker", { cache: "no-store", signal });
  if (!tokenResponse.ok) throw new Error(`Could not authorize download (${tokenResponse.status})`);
  const { accessToken } = await tokenResponse.json() as { accessToken?: string };
  if (!accessToken) throw new Error("Drive access token is unavailable");

  return accessToken;
}

/** Keep authorization local to this download. Large folders may outlive a token. */
export function createDriveDownloader() {
  let token: string | undefined;
  return async (fileId: string, signal?: AbortSignal): Promise<Response> => {
    token ??= await getDownloadToken(signal);
    const download = () => fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` }, signal },
    );
    let response = await download();
    if (response.status === 401) {
      token = await getDownloadToken(signal);
      response = await download();
    }
    if (!response.ok) throw new Error(`Drive download failed (${response.status})`);
    return response;
  };
}

export function fetchDriveFileDirect(fileId: string, signal?: AbortSignal): Promise<Response> {
  return createDriveDownloader()(fileId, signal);
}

type SaveFilePicker = (options: { suggestedName: string }) => Promise<{
  createWritable: () => Promise<WritableStream<Uint8Array>>;
}>;

/** Save directly from Drive; stream to disk where the browser supports it. */
export async function downloadDriveFileDirect(fileId: string, fileName: string): Promise<void> {
  const handle = await pickDownloadTarget(fileName);
  const response = await fetchDriveFileDirect(fileId);

  if (handle && response.body) {
    const writable = await handle.createWritable();
    await response.body.pipeTo(writable);
    return;
  }

  // Browsers without the File System Access API still download from Drive,
  // but must keep the Blob in browser memory until the save begins.
  downloadBlob(await response.blob(), fileName);
}

// Call before any awaits so the picker retains the original click's user activation.
export function pickDownloadTarget(fileName: string) {
  const browserWindow = window as Window & { showSaveFilePicker?: SaveFilePicker };
  return browserWindow.showSaveFilePicker?.({ suggestedName: fileName });
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
