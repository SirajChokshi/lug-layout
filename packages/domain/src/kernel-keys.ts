export interface KernelKeyed {
  readonly transient: boolean;
}

export interface KernelKeyLoader<T> {
  load(item: T, key: number): void;
  unload(key: number): void;
  pin(keys: ReadonlyArray<number>): void;
}

export class KernelKeys<T extends KernelKeyed & object> {
  private readonly keys = new WeakMap<T, number>();
  private readonly released: FinalizationRegistry<number>;
  private nextKey = 1;
  private last: T | null = null;
  private lastKey = 0;
  private transient: T | null = null;
  private transientKey = 0;
  private pinned: ReadonlySet<T> = new Set();

  constructor(private readonly loader: KernelKeyLoader<T>) {
    this.released = new FinalizationRegistry((key) => loader.unload(key));
  }

  keyOf(item: T): number {
    if (item === this.last) return this.lastKey;
    const key = item.transient ? this.transientKeyOf(item) : this.keptKeyOf(item);
    this.last = item;
    this.lastKey = key;
    return key;
  }

  pin(items: ReadonlySet<T>): void {
    this.pinned = items;
    const keys: number[] = [];
    for (const item of items) {
      const key = this.keys.get(item);
      if (key !== undefined) keys.push(key);
    }
    this.loader.pin(keys);
  }

  private keptKeyOf(item: T): number {
    let key = this.keys.get(item);
    if (key === undefined) {
      key = this.nextKey++;
      this.loader.load(item, key);
      this.keys.set(item, key);
      this.released.register(item, key);
      if (this.pinned.has(item)) this.pin(this.pinned);
    }
    return key;
  }

  private transientKeyOf(item: T): number {
    if (item === this.transient) return this.transientKey;
    if (this.transient !== null) this.loader.unload(this.transientKey);
    const key = this.nextKey++;
    this.loader.load(item, key);
    this.transient = item;
    this.transientKey = key;
    return key;
  }
}
