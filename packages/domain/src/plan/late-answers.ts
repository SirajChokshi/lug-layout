import type { CoverageRemote } from "../kernel-cover.ts";

interface Kept<V> {
  readonly value: V;
  readonly provisionalAt: number | null;
}

export class KeptUntilAnswered<K, V> {
  private readonly kept = new Map<K, Kept<V>>();

  get(remote: CoverageRemote | undefined, key: K, compute: () => V): V {
    const known = this.kept.get(key);
    if (known !== undefined) {
      if (known.provisionalAt === null) return known.value;
      if (known.provisionalAt === remote?.answersIn) {
        remote.stillWaits();
        return known.value;
      }
    }
    const asked = remote?.unanswered;
    const value = compute();
    const provisional = remote !== undefined && remote.unanswered !== asked;
    this.kept.set(key, { value, provisionalAt: provisional ? remote.answersIn : null });
    return value;
  }
}
