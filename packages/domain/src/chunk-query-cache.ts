import type { ChunkView } from "./world.ts";

interface Kept<T> {
  readonly revision: number;
  readonly value: T;
}

export class ChunkQueryCache<T> {
  private readonly kept = new Map<number, Kept<T>>();

  constructor(private readonly compute: (chunk: ChunkView) => T) {}

  read(chunk: ChunkView): T {
    const kept = this.kept.get(chunk.key);
    if (kept !== undefined && kept.revision === chunk.revision) return kept.value;
    const value = this.compute(chunk);
    this.kept.set(chunk.key, { revision: chunk.revision, value });
    return value;
  }

  clear(): void {
    this.kept.clear();
  }
}
