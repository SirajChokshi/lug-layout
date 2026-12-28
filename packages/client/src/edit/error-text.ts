import { PartBundleUnreachable } from "@brr/catalog";

const STORAGE_FULL = "QuotaExceededError";
const OFFLINE_DATA_CACHE = "brr-offline-data";

export async function releaseOfflineData(): Promise<void> {
  if (typeof caches === "undefined") return;
  await Promise.all([
    caches.delete(OFFLINE_DATA_CACHE).catch(() => false),
    caches.delete("brr-offline-prepared").catch(() => false),
  ]);
}
const BROWSER_NETWORK_ERROR =
  /(?:TypeError: )?(?:Failed to fetch|network error|NetworkError when attempting to fetch resource|Error in input stream|Load failed|The network connection was lost|The Internet connection appears to be offline)$/;
const NETWORK_FAILED = "the connection failed; check it and try again";
const SILENT_DOWNLOAD = /GET \S+ sent nothing for [\d.]+ s$/;
const DOWNLOAD_STOPPED = "the download stopped; check your connection and try again";
const STORAGE_LINK_ERROR =
  /Connection to Indexed Database server lost(?:\. Refresh the page to try again)?$/;
const STORAGE_LINK_LOST = "this browser lost its connection to the site's storage";
const PART_LIBRARY_UNREACHED =
  "the part library can't be reached; check your connection and try again";

export function storageIsFull(error: unknown): boolean {
  return error instanceof Error && error.name === STORAGE_FULL;
}

export function connectionFailed(error: unknown): boolean {
  if (error instanceof PartBundleUnreachable) return true;
  return error instanceof Error && BROWSER_NETWORK_ERROR.test(error.message);
}

export function unreadFileText(name: string): string {
  return `${name} couldn't be read: check it's still on this device, then try again`;
}

export function errorText(error: unknown): string {
  if (storageIsFull(error)) return "this browser's storage for the site is full";
  if (error instanceof PartBundleUnreachable) return PART_LIBRARY_UNREACHED;
  const text = error instanceof Error ? error.message || error.name : String(error);
  return text
    .replace(/\.+$/, "")
    .replace(BROWSER_NETWORK_ERROR, NETWORK_FAILED)
    .replace(SILENT_DOWNLOAD, DOWNLOAD_STOPPED);
}

export function saveErrorText(error: unknown): string {
  return errorText(error).replace(STORAGE_LINK_ERROR, STORAGE_LINK_LOST);
}

export function storageLinkLost(text: string): boolean {
  return text.endsWith(STORAGE_LINK_LOST);
}
