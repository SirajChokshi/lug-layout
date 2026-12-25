import { useSyncExternalStore } from "react";

interface SnapshotStore<T> {
  subscribe(listener: () => void): () => void;
  snapshot(): T;
}

export function useSnapshot<T>(store: SnapshotStore<T>): T {
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.snapshot(),
  );
}
