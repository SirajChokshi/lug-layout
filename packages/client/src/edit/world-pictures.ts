import { WORLD_REPOSITORY, type IWorldRepository } from "@brr/storage";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { IThumbnailRenderer } from "../catalog/worker-thumbnails.ts";
import { PLACEABLE_CATALOG, THUMBNAIL_RENDERER } from "../tokens.ts";
import { groupGhost, type GhostMember } from "./group-ghost.ts";

export interface IWorldPictures {
  picture(id: string): Promise<string | null>;
  keep(id: string, savedAt: number, source: PictureSource): void;
  keepUnlessKept(id: string, savedAt: number, source: PictureSource, now?: boolean): void;
  flush(): void;
  carry(id: string, from: number, to: number): void;
  forget(id: string): void;
  subscribe(listener: (id: string) => void): () => void;
}

export interface PictureSource {
  members(): ReadonlyArray<GhostMember> | null;
  notLoaded(): number;
}

interface KeptPicture {
  readonly savedAt: number;
  readonly notLoaded: number;
}

interface StoredPicture extends KeptPicture {
  readonly url: string;
}

interface PendingPicture {
  savedAt: number;
  notLoaded: number;
  snapshot: ReadonlyArray<GhostMember> | null;
  readonly url: Promise<string | null>;
  readonly start: () => void;
  started: boolean;
  cancelled: boolean;
}

const PICTURE_PREFIX = "data:image/png;base64,";
const STUDS_UP_TO_PARTS = 4_000;
const PICTURE_SETTLE_MS = 2_000;
const ORIGIN = { refId: 0, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0 } as const;

function storedPicture(value: unknown): StoredPicture | null {
  if (typeof value !== "object" || value === null) return null;
  const savedAt: unknown = "savedAt" in value ? value.savedAt : null;
  const url: unknown = "url" in value ? value.url : null;
  const notLoaded: unknown = "notLoaded" in value ? value.notLoaded : 0;
  return typeof savedAt === "number" && typeof url === "string" && url.startsWith(PICTURE_PREFIX)
    ? { savedAt, url, notLoaded: typeof notLoaded === "number" ? notLoaded : 0 }
    : null;
}

function shows(
  kept: KeptPicture | null | undefined,
  savedAt: number,
  source: PictureSource,
): boolean {
  return (
    kept?.savedAt === savedAt && (kept.notLoaded === 0 || kept.notLoaded <= source.notLoaded())
  );
}

@injectable()
export class WorldPictures implements IWorldPictures {
  private readonly pending = new Map<string, PendingPicture>();
  private readonly kept = new Map<string, KeptPicture>();
  private readonly listeners = new Set<(id: string) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    @inject(WORLD_REPOSITORY) private readonly repository: Pick<
      IWorldRepository,
      "picture" | "putPicture"
    >,
    @inject(PLACEABLE_CATALOG)
    private readonly catalog: Pick<IPlaceableCatalog, "instancesThumbnail">,
    @inject(THUMBNAIL_RENDERER) private readonly renderer: IThumbnailRenderer,
  ) {}

  async picture(id: string): Promise<string | null> {
    const pending = this.pending.get(id);
    if (pending) {
      pending.start();
      const drawn = await pending.url;
      if (drawn !== null) return drawn;
    }
    return storedPicture(await this.repository.picture(id).catch(() => null))?.url ?? null;
  }

  keep(id: string, savedAt: number, source: PictureSource): void {
    const earlier = this.pending.get(id);
    if (earlier) earlier.cancelled = true;
    const started = Promise.withResolvers<void>();
    const pending: PendingPicture = {
      savedAt,
      notLoaded: 0,
      snapshot: null,
      start: () => {
        if (pending.started) return;
        pending.started = true;
        if (!pending.cancelled) {
          pending.snapshot = source.members();
          pending.notLoaded = source.notLoaded();
        }
        started.resolve();
      },
      started: false,
      cancelled: false,
      url: started.promise.then(() => {
        const drawn = this.queue.then(() => this.draw(id, pending));
        this.queue = drawn;
        return drawn;
      }),
    };
    this.pending.set(id, pending);
    void pending.url.then(() => {
      if (this.pending.get(id) === pending) this.pending.delete(id);
    });
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), PICTURE_SETTLE_MS);
  }

  keepUnlessKept(id: string, savedAt: number, source: PictureSource, now = false): void {
    const earlier = this.pending.get(id);
    if (shows(earlier, savedAt, source)) {
      if (now) this.flush();
      return;
    }
    if (now) {
      if (shows(this.kept.get(id), savedAt, source)) return;
      this.keep(id, savedAt, source);
      this.flush();
      return;
    }
    this.queue = this.queue.then(async () => {
      const kept = storedPicture(await this.repository.picture(id).catch(() => null));
      if (kept !== null) this.remember(id, kept.savedAt, kept.notLoaded);
      if (shows(kept, savedAt, source) || this.pending.get(id) !== earlier) return;
      this.keep(id, savedAt, source);
    });
  }

  flush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const pending of this.pending.values()) pending.start();
  }

  carry(id: string, from: number, to: number): void {
    const known = this.kept.get(id);
    if (known?.savedAt === from) this.remember(id, to, known.notLoaded);
    const pending = this.pending.get(id);
    if (pending?.savedAt === from) {
      pending.savedAt = to;
      return;
    }
    this.queue = this.queue.then(async () => {
      const kept = storedPicture(await this.repository.picture(id).catch(() => null));
      if (kept?.savedAt === from) {
        await this.repository.putPicture(id, { ...kept, savedAt: to }).catch(() => undefined);
        this.remember(id, to, kept.notLoaded);
      }
    });
  }

  forget(id: string): void {
    const pending = this.pending.get(id);
    if (pending) pending.cancelled = true;
    this.pending.delete(id);
    this.kept.delete(id);
    pending?.start();
  }

  subscribe(listener: (id: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private remember(id: string, savedAt: number, notLoaded: number): void {
    this.kept.set(id, { savedAt, notLoaded });
  }

  private async draw(id: string, pending: PendingPicture): Promise<string | null> {
    const snapshot = pending.snapshot;
    if (pending.cancelled || snapshot === null) return null;
    try {
      const scene = groupGhost(snapshot, ORIGIN);
      if (scene.count === 0) return null;
      const instances =
        scene.count <= STUDS_UP_TO_PARTS
          ? scene
          : {
              ...scene,
              studs: {
                count: 0,
                primitiveIndex: new Uint8Array(0),
                colorIndex: new Uint16Array(0),
                matrices: new Float32Array(0),
              },
            };
      const thumbnail = await this.catalog.instancesThumbnail(instances, false);
      const url = await this.renderer.renderThumbnail(thumbnail);
      if (pending.cancelled) return null;
      const kept = storedPicture(await this.repository.picture(id).catch(() => null));
      if (pending.cancelled || (kept !== null && kept.savedAt > pending.savedAt)) return null;
      const { savedAt, notLoaded } = pending;
      await this.repository.putPicture(id, { savedAt, notLoaded, url }).catch(() => undefined);
      this.remember(id, savedAt, notLoaded);
      for (const listener of this.listeners) listener(id);
      return url;
    } catch {
      return null;
    }
  }
}
