export const KNOWN_OUTLINE = -1;

export interface SharedOutline {
  readonly number: number;
  readonly points: Float64Array;
  uses: number;
}

export class OutlineLists {
  private readonly lists = new Map<number, SharedOutline[]>();

  constructor(private readonly forget: (outline: SharedOutline) => void) {}

  get all(): ReadonlyMap<number, ReadonlyArray<SharedOutline>> {
    return this.lists;
  }

  open(clearance: number): void {
    if (!this.lists.has(clearance)) this.lists.set(clearance, []);
  }

  of(clearance: number): ReadonlyArray<SharedOutline> {
    const list = this.lists.get(clearance);
    if (!list) throw new RangeError(`there is no track clearance ${clearance}`);
    return list;
  }

  count(clearance: number): number {
    return this.lists.get(clearance)?.length ?? 0;
  }

  add(clearance: number, outline: SharedOutline): void {
    const list = this.lists.get(clearance);
    if (!list) throw new RangeError(`there is no track clearance ${clearance}`);
    list.push(outline);
    outline.uses++;
  }

  truncate(clearance: number, count: number): void {
    const list = this.lists.get(clearance);
    if (!list) return;
    while (list.length > count) {
      const outline = list.pop();
      if (outline && --outline.uses === 0) this.forget(outline);
    }
  }

  drop(clearance: number): boolean {
    this.truncate(clearance, 0);
    return this.lists.delete(clearance);
  }

  clear(): void {
    for (const clearance of this.lists.keys()) this.truncate(clearance, 0);
    this.lists.clear();
  }
}
