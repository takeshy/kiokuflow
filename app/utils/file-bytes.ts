import { bytesToBase64 } from "./media-utils";

export async function fileToBase64(file: Blob): Promise<string> {
  if (typeof FileReader === "undefined") return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
  return dataUrl.split(",")[1] ?? "";
}
