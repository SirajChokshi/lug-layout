import { inject, injectable } from "inversify";
import type { ITrackEditSession } from "../edit/track-edit-session.ts";
import { PLACEABLE_CATALOG, THUMBNAIL_RENDERER, TRACK_EDIT_SESSION } from "../tokens.ts";
import type { IPlaceableCatalog } from "./placeable-catalog.ts";
import type { ItemThumbnail } from "./thumbnail-scene.ts";
import type { IThumbnailRenderer } from "./worker-thumbnails.ts";

export interface IPaletteThumbnails {
  subscribe(listener: () => void): () => void;
  snapshot(): ReadonlyMap<string, string>;
  request(itemId: string): void;
}

const IDLE_WAIT_LIMIT_MS = 1_000;
const POINTER_QUIET_MS = 1_000;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function after(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function idle(): Promise<void> {
  if (typeof requestIdleCallback !== "function") return after(0);
  return new Promise((resolve) =>
    requestIdleCallback(() => resolve(), { timeout: IDLE_WAIT_LIMIT_MS }),
  );
}

class PointerQuiet {
  private lastActiveMs = Number.NEGATIVE_INFINITY;
  private readonly noteActive = (): void => {
    this.lastActiveMs = performance.now();
  };

  constructor() {
    if (typeof addEventListener !== "function") return;
    addEventListener("pointermove", this.noteActive, { passive: true });
    addEventListener("pointerdown", this.noteActive, { passive: true });
  }

  async settled(): Promise<void> {
    for (let wait = this.remainingMs(); wait > 0; wait = this.remainingMs()) await after(wait);
    await idle();
  }

  private remainingMs(): number {
    return this.lastActiveMs + POINTER_QUIET_MS - performance.now();
  }
}

@injectable()
export class PaletteThumbnails implements IPaletteThumbnails {
  private readonly listeners = new Set<() => void>();
  private urls: ReadonlyMap<string, string> = new Map();
  private readonly asked = new Set<string>();
  private readonly queue: Array<{ readonly itemId: string; readonly source: ItemThumbnail }> = [];
  private draining = false;
  private readonly quiet = new PointerQuiet();

  constructor(
    @inject(PLACEABLE_CATALOG)
    private readonly catalog: Pick<IPlaceableCatalog, "itemThumbnail" | "instancesThumbnail">,
    @inject(THUMBNAIL_RENDERER) private readonly renderer: IThumbnailRenderer,
    @inject(TRACK_EDIT_SESSION) private readonly track: Pick<ITrackEditSession, "itemInstances">,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): ReadonlyMap<string, string> {
    return this.urls;
  }

  request(itemId: string): void {
    if (this.asked.has(itemId)) return;
    this.asked.add(itemId);
    void this.source(itemId).then((source) => {
      if (!source) return;
      this.queue.push({ itemId, source });
      void this.drain();
    });
  }

  private async source(itemId: string): Promise<ItemThumbnail | null> {
    const found = await this.catalog.itemThumbnail(itemId);
    if (found) return found;
    const instances = this.track.itemInstances(itemId);
    return instances ? this.catalog.instancesThumbnail(instances) : null;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
        await this.quiet.settled();
        const url = await this.renderer.renderThumbnail(next.source);
        this.urls = new Map(this.urls).set(next.itemId, url);
        for (const listener of this.listeners) listener();
        await nextFrame();
      }
    } finally {
      this.draining = false;
    }
  }
}
