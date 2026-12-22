import { injectable } from "inversify";

export interface WorldLease {
  readonly exclusive: boolean;
  readonly whenExclusive: Promise<void>;
  readonly whenLost: Promise<void>;
  seize(): Promise<void>;
  handBack(): void;
  release(): void;
}

export interface IWorldLocks {
  hold(id: string): Promise<WorldLease>;
}

const WORLD_LOCK_PREFIX = "brr-world-";

const IGNORE = (): void => undefined;

class Signal {
  resolve: () => void = IGNORE;
  readonly promise = new Promise<void>((done) => {
    this.resolve = done;
  });
}

class LocalLease implements WorldLease {
  readonly exclusive = true;
  readonly whenExclusive = Promise.resolve();
  readonly whenLost = new Promise<void>(() => undefined);
  private readonly held = new Signal();

  seize(): Promise<void> {
    return Promise.resolve();
  }

  handBack(): void {}

  release(): void {
    this.held.resolve();
  }
}

class BrowserLease implements WorldLease {
  exclusive = false;
  private granted = new Signal();
  private lost = new Signal();
  private holding: Signal | null = null;
  private waiting: AbortController | null = null;
  private generation = 0;
  private released = false;

  constructor(
    private readonly locks: LockManager,
    private readonly name: string,
  ) {}

  get whenExclusive(): Promise<void> {
    return this.granted.promise;
  }

  get whenLost(): Promise<void> {
    return this.lost.promise;
  }

  async open(): Promise<void> {
    const generation = ++this.generation;
    const got = await new Promise<boolean>((resolve) => {
      this.request(generation, { ifAvailable: true }, resolve).catch(IGNORE);
    });
    if (!got) this.queue();
  }

  seize(): Promise<void> {
    if (this.exclusive || this.released) return Promise.resolve();
    this.waiting?.abort();
    this.waiting = null;
    const generation = ++this.generation;
    return new Promise<void>((resolve) => {
      this.request(generation, { steal: true }, () => resolve()).catch(() => resolve());
    });
  }

  handBack(): void {
    if (!this.exclusive || this.released) return;
    this.queue();
    this.letGo();
  }

  release(): void {
    this.released = true;
    this.generation++;
    this.waiting?.abort();
    this.waiting = null;
    this.holding?.resolve();
    this.holding = null;
    this.exclusive = false;
  }

  private queue(): void {
    if (this.released) return;
    const generation = ++this.generation;
    this.waiting = new AbortController();
    this.request(generation, { signal: this.waiting.signal }, IGNORE).catch(IGNORE);
  }

  private letGo(): void {
    this.exclusive = false;
    this.lost.resolve();
    this.lost = new Signal();
    this.granted = new Signal();
    const holding = this.holding;
    this.holding = null;
    holding?.resolve();
  }

  private async request(generation: number, options: LockOptions, settled: (got: boolean) => void) {
    try {
      await this.locks.request(this.name, options, async (lock) => {
        if (lock === null) {
          settled(false);
          return;
        }
        if (this.released || generation !== this.generation) {
          settled(false);
          return;
        }
        this.waiting = null;
        const holding = new Signal();
        this.holding = holding;
        this.exclusive = true;
        this.granted.resolve();
        settled(true);
        await holding.promise;
      });
    } catch (error) {
      settled(false);
      if (!this.released && generation === this.generation && this.exclusive) {
        this.exclusive = false;
        this.holding = null;
        this.lost.resolve();
        this.lost = new Signal();
        this.granted = new Signal();
        this.queue();
      }
      throw error;
    }
  }
}

@injectable()
export class WebWorldLocks implements IWorldLocks {
  async hold(id: string): Promise<WorldLease> {
    const locks = globalThis.navigator?.locks;
    if (!locks) return new LocalLease();
    const lease = new BrowserLease(locks, `${WORLD_LOCK_PREFIX}${id}`);
    await lease.open();
    return lease;
  }
}
