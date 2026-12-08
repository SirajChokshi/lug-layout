import type { IByteCache } from "@brr/import";

const HELD_BYTES_LIMIT = 64 * 1024 * 1024;

export interface IHeldWrites extends IByteCache {
  flush(): Promise<void>;
}

export class HeldWrites implements IHeldWrites {
  private readonly held = new Map<string, Uint8Array>();
  private heldBytes = 0;
  private flushing: Promise<void> = Promise.resolve();

  constructor(private readonly cache: IByteCache) {}

  async get(key: string): Promise<Uint8Array | undefined> {
    return this.held.get(key) ?? this.cache.get(key);
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.heldBytes += bytes.length - (this.held.get(key)?.length ?? 0);
    this.held.set(key, bytes);
    if (this.heldBytes > HELD_BYTES_LIMIT) void this.flush();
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
