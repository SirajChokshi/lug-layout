import type { IByteCache } from "@brr/import";

export const HELD_BYTES_LIMIT = 64 * 1024 * 1024;
export const BATCH_HELD_BYTES_LIMIT = 8 * 1024 * 1024;

export interface IHeldWrites extends IByteCache {
  flush(): Promise<void>;
  limit?(bytes: number): void;
}

export class HeldWrites implements IHeldWrites {
  private readonly held = new Map<string, Uint8Array>();
  private heldBytes = 0;
  private heldLimit = HELD_BYTES_LIMIT;
  private flushing: Promise<void> = Promise.resolve();

  constructor(private readonly cache: IByteCache) {}

  async get(key: string): Promise<Uint8Array | undefined> {
    return this.held.get(key) ?? this.cache.get(key);
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.heldBytes += bytes.length - (this.held.get(key)?.length ?? 0);
    this.held.set(key, bytes);
    if (this.heldBytes > this.heldLimit) void this.flush();
  }

  limit(bytes: number): void {
    this.heldLimit = bytes;
  }

  flush(): Promise<void> {
    this.flushing = this.flushing.then(() => this.writeHeld());
    return this.flushing;
  }

  private async writeHeld(): Promise<void> {
    for (const [key, bytes] of this.held) {
      await this.cache.put(key, bytes).catch(() => undefined);
      if (this.held.get(key) !== bytes) continue;
      this.held.delete(key);
      this.heldBytes -= bytes.length;
    }
  }
}
