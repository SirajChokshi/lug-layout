export interface StorageEstimator {
  estimate(): Promise<StorageEstimate>;
}

export function isStorageEstimator(storage: unknown): storage is StorageEstimator {
  return (
    typeof storage === "object" &&
    storage !== null &&
    typeof Reflect.get(storage, "estimate") === "function"
  );
}
