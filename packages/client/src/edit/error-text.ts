const STORAGE_FULL = "QuotaExceededError";
const OFFLINE_DATA_CACHE = "brr-offline-data";

export async function releaseOfflineData(): Promise<void> {
  if (typeof caches === "undefined") return;
  await caches.delete(OFFLINE_DATA_CACHE).catch(() => false);
}

export function storageIsFull(error: unknown): boolean {
  return error instanceof Error && error.name === STORAGE_FULL;
}

export function errorText(error: unknown): string {
  if (storageIsFull(error)) return "this browser's storage for the site is full";
  const text = error instanceof Error ? error.message || error.name : String(error);
  return text.replace(/\.+$/, "");
}
