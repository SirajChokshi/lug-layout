const UNOWNED = -1;
const FIRST_CAPACITY = 16;

export function sharedOwner(lifted: ReadonlyArray<{ readonly owner?: number }>): {
  readonly owner?: number;
} {
  const owner = lifted[0]?.owner;
  return owner !== undefined && lifted.every((at) => at.owner === owner) ? { owner } : {};
}

export function sharedGroup(
  lifted: ReadonlyArray<{ readonly group: number | null }>,
): number | null {
  const group = lifted[0]?.group ?? null;
  return lifted.every((at) => at.group === group) ? group : null;
}

export class TrackOwners {
  private size = 0;
  private owners = new Int32Array(FIRST_CAPACITY).fill(UNOWNED);

  owner(at: number): number | null {
    if (at < 0 || at >= this.size) return null;
    const owner = this.owners[at] ?? UNOWNED;
    return owner === UNOWNED ? null : owner;
  }

  insert(at: number, owner: number | undefined): void {
    if (this.size === this.owners.length) {
      const grown = new Int32Array(this.owners.length * 2).fill(UNOWNED);
      grown.set(this.owners);
      this.owners = grown;
    }
    this.owners.copyWithin(at + 1, at, this.size);
    this.size++;
    this.owners[at] = owner ?? UNOWNED;
  }

  remove(at: number): void {
    this.owners.copyWithin(at, at + 1, this.size);
    this.size--;
  }
}
