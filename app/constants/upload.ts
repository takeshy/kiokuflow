/** Per-file limit for direct Drive uploads, independent of subscription and cache limits. */
export const DRIVE_UPLOAD_LIMIT_BYTES = 5 * 1024 ** 3;

export function isValidDriveUploadSize(bytes: number): boolean {
  return Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= DRIVE_UPLOAD_LIMIT_BYTES;
}
