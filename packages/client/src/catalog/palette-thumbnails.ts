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
  request(itemId: string, first?: boolean): () => void;
}

const IDLE_WAIT_LIMIT_MS = 1_000;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function idle(): Promise<void> {
  if (typeof requestIdleCallback !== "function") return Promise.resolve();
  return new Promise((resolve) =>
    requestIdleCallback(() => resolve(), { timeout: IDLE_WAIT_LIMIT_MS }),
  );
}

interface Preview {
  readonly itemId: string;
  readonly retry: boolean;
  readonly source: ItemThumbnail;
}

@injectable()
export class PaletteThumbnails implements IPaletteThumbnails {
  private readonly listeners = new Set<() => void>();
  private view: PaletteThumbnailsView = { urls: new Map(), failed: new Set() };
  private readonly asked = new Set<string>();
  private readonly retried = new Set<string>();
  private readonly showing = new Map<string, number>();
  private readonly first = new Map<string, number>();
  private readonly queue: Preview[] = [];
  private draining = false;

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

  request(itemId: string, first = false): () => void {
    this.showing.set(itemId, (this.showing.get(itemId) ?? 0) + 1);
    if (first) this.first.set(itemId, (this.first.get(itemId) ?? 0) + 1);
    this.ask(itemId);
    let shown = true;
    return () => {
      if (!shown) return;
      shown = false;
      this.hide(itemId);
      if (first) {
        const left = (this.first.get(itemId) ?? 0) - 1;
        if (left > 0) this.first.set(itemId, left);
        else this.first.delete(itemId);
      }
    };
  }

  private hide(itemId: string): void {
    const left = (this.showing.get(itemId) ?? 0) - 1;
    if (left > 0) this.showing.set(itemId, left);
    else this.showing.delete(itemId);
  }

  private ask(itemId: string): void {
    const retry = this.asked.has(itemId);
    if (retry) {
      if (!this.view.failed.has(itemId) || this.retried.has(itemId)) return;
      this.retried.add(itemId);
    }
    this.asked.add(itemId);
    void this.prepare(itemId, retry);
  }

  private async prepare(itemId: string, retry: boolean): Promise<void> {
    try {
      const source = await this.source(itemId, retry);
      if (!source) return;
      this.queue.push({ itemId, retry, source });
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
      while (this.queue.length > 0) {
        const waiting =
          this.queue.find((preview) => this.first.has(preview.itemId)) ?? this.queue[0];
        if (waiting !== undefined && this.showing.has(waiting.itemId)) await idle();
        const at = this.queue.findIndex((preview) => this.first.has(preview.itemId));
        const next = this.queue.splice(Math.max(0, at), 1)[0];
        if (next === undefined) break;
        if (!this.showing.has(next.itemId)) {
          this.unask(next);
          continue;
        }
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

  private unask({ itemId, retry }: Preview): void {
    if (retry) this.retried.delete(itemId);
    else this.asked.delete(itemId);
  }

  private async drawn(itemId: string, source: ItemThumbnail): Promise<string | null> {
    try {
      return await this.renderer.renderThumbnail(source);
    } catch (error) {
      this.notDrawn(itemId, error);
      if (error instanceof ImportCancelled) this.request(itemId);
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
