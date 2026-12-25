import { inject, injectable } from "inversify";
import type { ITrackEditSession } from "../edit/track-edit-session.ts";
import { ImportCancelled } from "../import/import-cancelled.ts";
import { PLACEABLE_CATALOG, THUMBNAIL_RENDERER, TRACK_EDIT_SESSION } from "../tokens.ts";
import type { IPlaceableCatalog } from "./placeable-catalog.ts";
import type { ItemThumbnail } from "./thumbnail-scene.ts";
import type { IThumbnailRenderer } from "./worker-thumbnails.ts";

export interface PaletteThumbnailsView {
  readonly urls: ReadonlyMap<string, string>;
  readonly failed: ReadonlySet<string>;
}

export interface IPaletteThumbnails {
  subscribe(listener: () => void): () => void;
  snapshot(): PaletteThumbnailsView;
  request(itemId: string, first?: boolean): void;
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
  private view: PaletteThumbnailsView = { urls: new Map(), failed: new Set() };
  private readonly asked = new Set<string>();
  private readonly retried = new Set<string>();
  private readonly first = new Set<string>();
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

  snapshot(): PaletteThumbnailsView {
    return this.view;
  }

  request(itemId: string, first = false): void {
    if (first) this.bringForward(itemId);
    const retry = this.asked.has(itemId);
    if (retry) {
      if (!this.view.failed.has(itemId) || this.retried.has(itemId)) return;
      this.retried.add(itemId);
    }
    this.asked.add(itemId);
    void this.prepare(itemId, retry);
  }

  private bringForward(itemId: string): void {
    this.first.add(itemId);
    const at = this.queue.findIndex((queued) => queued.itemId === itemId);
    if (at > 0) this.queue.unshift(...this.queue.splice(at, 1));
  }

  private async prepare(itemId: string, retry: boolean): Promise<void> {
    try {
      const source = await this.source(itemId, retry);
      if (!source) return;
      if (this.first.has(itemId)) this.queue.unshift({ itemId, source });
      else this.queue.push({ itemId, source });
      void this.drain();
    } catch (error) {
      this.notDrawn(itemId, error);
    }
  }

  private async source(itemId: string, retry: boolean): Promise<ItemThumbnail | null> {
    const found = await this.catalog.itemThumbnail(itemId, retry);
    if (found) return found;
    const instances = this.track.itemInstances(itemId);
    return instances ? this.catalog.instancesThumbnail(instances, retry) : null;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
        await this.quiet.settled();
        const url = await this.drawn(next.itemId, next.source);
        if (url === null) continue;
        const failed = new Set(this.view.failed);
        failed.delete(next.itemId);
        this.changed({ urls: new Map(this.view.urls).set(next.itemId, url), failed });
        await nextFrame();
      }
    } finally {
      this.draining = false;
    }
  }

  private async drawn(itemId: string, source: ItemThumbnail): Promise<string | null> {
    try {
      return await this.renderer.renderThumbnail(source);
    } catch (error) {
      this.notDrawn(itemId, error);
      return null;
    }
  }

  private notDrawn(itemId: string, error: unknown): void {
    if (error instanceof ImportCancelled) this.asked.delete(itemId);
    else if (!this.view.failed.has(itemId)) {
      this.changed({ ...this.view, failed: new Set(this.view.failed).add(itemId) });
    }
  }

  private changed(view: PaletteThumbnailsView): void {
    this.view = view;
    for (const listener of this.listeners) listener();
  }
}
