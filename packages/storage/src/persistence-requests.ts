import { inject, injectable } from "inversify";
import type { PersistentStorage } from "./persistent-storage.ts";
import { PERSISTENT_STORAGE } from "./tokens.ts";

export interface IPersistenceRequests {
  persist(): Promise<boolean>;
  onSettled(listener: () => void): () => void;
}

@injectable()
export class PersistenceRequests implements IPersistenceRequests {
  private readonly settledListeners = new Set<() => void>();

  constructor(
    @inject(PERSISTENT_STORAGE) private readonly platform: Pick<
      PersistentStorage,
      "persist"
    > | null,
  ) {}

  async persist(): Promise<boolean> {
    if (this.platform === null) return false;
    try {
      return await this.platform.persist();
    } finally {
      for (const listener of this.settledListeners) listener();
    }
  }

  onSettled(listener: () => void): () => void {
    this.settledListeners.add(listener);
    return () => {
      this.settledListeners.delete(listener);
    };
  }
}
