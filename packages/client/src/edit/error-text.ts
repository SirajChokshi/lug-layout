const STORAGE_FULL = "QuotaExceededError";

export function storageIsFull(error: unknown): boolean {
  return error instanceof Error && error.name === STORAGE_FULL;
}

export function errorText(error: unknown): string {
  if (storageIsFull(error)) return "this browser's storage for the site is full";
  const text = error instanceof Error ? error.message || error.name : String(error);
  return text.replace(/\.+$/, "");
}
