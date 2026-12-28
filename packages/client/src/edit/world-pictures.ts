import { WORLD_REPOSITORY, type IWorldRepository } from "@brr/storage";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { IThumbnailRenderer } from "../catalog/worker-thumbnails.ts";
import { PAGE_VISIBILITY, PLACEABLE_CATALOG, THUMBNAIL_RENDERER } from "../tokens.ts";
import { groupGhost, type GhostMember } from "./group-ghost.ts";

export interface IWorldPictures {
  picture(id: string): Promise<string | null>;
  keep(id: string, source: PictureSource, members: PictureMembers): void;
  keepUnlessKept(id: string, source: PictureSource, members: PictureMembers, now?: boolean): void;
  flush(): void;
  dispose(): void;
  carry(id: string, from: number, to: number): void;
  forget(id: string): void;
  subscribe(listener: (id: string) => void): () => void;
}

export type PageVisibility = Pick<Document, "visibilityState" | "addEventListener">;

export type PictureMembers = () => ReadonlyArray<GhostMember> | null;

export interface PictureSource {
  readonly savedAt: number;
  readonly missing: number;
}

interface StoredPicture {
  readonly savedAt: number;
  readonly missing: number | null;
  readonly url: string;
}

interface PendingPicture {
  source: PictureSource;
  readonly members: PictureMembers;
  snapshot: ReadonlyArray<GhostMember> | null;
  readonly url: Promise<string | null>;
  readonly start: () => void;
  started: boolean;
  cancelled: boolean;
}

const PICTURE_PREFIX = "data:image/png;base64,";
const STUDS_UP_TO_PARTS = 4_000;
const PICTURE_PAUSE_MS = 30_000;
const WANTED_PICTURE_PAUSE_MS = 2_000;
const ORIGIN = { refId: 0, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0 } as const;

function storedPicture(value: unknown): StoredPicture | null {
  if (typeof value !== "object" || value === null) return null;
  const savedAt: unknown = "savedAt" in value ? value.savedAt : null;
  const missing: unknown = "missing" in value ? value.missing : null;
  const url: unknown = "url" in value ? value.url : null;
  return typeof savedAt === "number" && typeof url === "string" && url.startsWith(PICTURE_PREFIX)
    ? { savedAt, missing: typeof missing === "number" ? missing : null, url }
    : null;
}

function shows(
  drawn: Omit<StoredPicture, "url"> | null | undefined,
  source: PictureSource,
): boolean {
  if (!drawn || drawn.missing === null) return false;
  return drawn.savedAt === source.savedAt && drawn.missing <= source.missing;
}

@injectable()
export class WorldPictures implements IWorldPictures {
  private readonly pending = new Map<string, PendingPicture>();
  private readonly comparing = new Map<string, Promise<void>>();
  private readonly keptFrom = new Map<string, Omit<StoredPicture, "url">>();
  private readonly listeners = new Set<(id: string) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(
    @inject(WORLD_REPOSITORY) private readonly repository: Pick<
      IWorldRepository,
      "picture" | "putPicture"
    >,
    @inject(PLACEABLE_CATALOG)
    private readonly catalog: Pick<IPlaceableCatalog, "instancesThumbnail">,
    @inject(THUMBNAIL_RENDERER) private readonly renderer: IThumbnailRenderer,
    @inject(PAGE_VISIBILITY) private readonly page: PageVisibility | null,
  ) {
    page?.addEventListener("visibilitychange", () => {
      if (this.hidden()) this.flush();
    });
  }

  private hidden(): boolean {
    return this.page?.visibilityState === "hidden";
  }

  async picture(id: string): Promise<string | null> {
    await this.comparing.get(id);
    const pending = this.pending.get(id);
    if (pending) {
      pending.start();
      const drawn = await pending.url;
      if (drawn !== null) return drawn;
    }
    return storedPicture(await this.repository.picture(id).catch(() => null))?.url ?? null;
  }

  keep(id: string, source: PictureSource, members: PictureMembers): void {
    if (this.disposed) return;
    const earlier = this.pending.get(id);
    if (earlier) earlier.cancelled = true;
    const started = Promise.withResolvers<void>();
    const pending: PendingPicture = {
      source,
      members,
      snapshot: null,
      start: () => {
        if (pending.started) return;
        pending.started = true;
        if (!pending.cancelled) pending.snapshot = pending.members();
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
    const wanted = this.hidden() || this.listeners.size > 0;
    this.timer = setTimeout(
      () => this.flush(),
      wanted ? WANTED_PICTURE_PAUSE_MS : PICTURE_PAUSE_MS,
    );
  }

  keepUnlessKept(id: string, source: PictureSource, members: PictureMembers, now = false): void {
    const earlier = this.pending.get(id);
    if (shows(earlier?.source, source)) {
      if (now) this.flush();
      return;
    }
    if (now) {
      if (shows(this.keptFrom.get(id), source)) return;
      this.keep(id, source, members);
      this.flush();
      return;
    }
    const compared = this.queue.then(async () => {
      const kept = storedPicture(await this.repository.picture(id).catch(() => null));
      if (kept !== null) this.keptFrom.set(id, kept);
      if (shows(kept, source) || this.pending.get(id) !== earlier) return;
      this.keep(id, source, members);
    });
    this.queue = compared;
    this.comparing.set(id, compared);
  }

  flush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const pending of this.pending.values()) pending.start();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const [id, pending] of this.pending) {
      if (pending.started) continue;
      pending.cancelled = true;
      this.pending.delete(id);
      pending.start();
    }
  }

  carry(id: string, from: number, to: number): void {
    const known = this.keptFrom.get(id);
    if (known?.savedAt === from) this.keptFrom.set(id, { ...known, savedAt: to });
    if (this.carryPending(id, from, to)) return;
    this.queue = this.queue.then(async () => {
      this.carryPending(id, from, to);
      const kept = storedPicture(await this.repository.picture(id).catch(() => null));
      if (kept?.savedAt === from) {
        const carried = { ...kept, savedAt: to };
        await this.repository.putPicture(id, carried).catch(() => undefined);
        this.keptFrom.set(id, carried);
      }
    });
  }

  private carryPending(id: string, from: number, to: number): boolean {
    const pending = this.pending.get(id);
    if (pending?.source.savedAt !== from) return false;
    pending.source = { ...pending.source, savedAt: to };
    return true;
  }

  forget(id: string): void {
    const pending = this.pending.get(id);
    if (pending) pending.cancelled = true;
    this.pending.delete(id);
    this.keptFrom.delete(id);
    this.comparing.delete(id);
    pending?.start();
  }

  subscribe(listener: (id: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async draw(id: string, pending: PendingPicture): Promise<string | null> {
    const snapshot = pending.snapshot;
    if (pending.cancelled || snapshot === null) return null;
    const drawn = storedPicture(await this.repository.picture(id).catch(() => null));
    if (pending.cancelled) return null;
    if (drawn !== null && shows(drawn, pending.source)) {
      this.keptFrom.set(id, drawn);
      for (const listener of this.listeners) listener(id);
      return drawn.url;
    }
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
      if (pending.cancelled || (kept !== null && kept.savedAt > pending.source.savedAt))
        return null;
      await this.repository.putPicture(id, { ...pending.source, url }).catch(() => undefined);
      this.keptFrom.set(id, pending.source);
      for (const listener of this.listeners) listener(id);
      return url;
    } catch {
      return null;
    }
  }
}
