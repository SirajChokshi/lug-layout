import type { CatalogPackFiles, MeshPackRef } from "@brr/schema/bundle";
import type { FetchPriority } from "./part-bundle.ts";

const LEAST_WANTED_SHARE = 0.25;

export interface MeshPackSource {
  fetch(file: string, priority: FetchPriority): Promise<CatalogPackFiles>;
  setPriority(file: string, priority: FetchPriority): void;
}

interface WantedMesh {
  priority: FetchPriority;
  readonly choose: (pack: MeshPack | null) => void;
}

class MeshPack {
  readonly meshes: ReadonlySet<string>;
  private readonly unread: Set<string>;
  private contents: Promise<CatalogPackFiles> | null = null;

  constructor(
    private readonly ref: MeshPackRef,
    private readonly source: MeshPackSource,
  ) {
    this.meshes = new Set(ref.meshes);
    this.unread = new Set(ref.meshes);
  }

  get atStart(): boolean {
    return this.ref.atStart === true;
  }

  holds(mesh: string): boolean {
    return this.contents !== null && this.unread.has(mesh);
  }

  open(priority: FetchPriority): void {
    if (this.contents !== null) return;
    const contents = this.source.fetch(this.ref.file, priority);
    this.contents = contents;
    contents.catch(() => {
      if (this.contents === contents) this.contents = null;
    });
  }

  hurry(): void {
    this.source.setPriority(this.ref.file, "high");
  }

  async read(mesh: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const contents = this.contents;
    if (contents === null) return null;
    let files: CatalogPackFiles;
    try {
      files = await contents;
    } catch {
      return null;
    }
    return files.get(mesh)?.slice() ?? null;
  }

  forget(mesh: string): void {
    if (this.unread.delete(mesh) && this.unread.size === 0) this.contents = null;
  }
}

export class MeshPacks {
  private readonly packs: ReadonlyArray<MeshPack>;
  private readonly wanted = new Map<string, WantedMesh>();

  constructor(refs: ReadonlyArray<MeshPackRef>, source: MeshPackSource) {
    this.packs = refs.map((ref) => new MeshPack(ref, source));
  }

  openAtStart(): void {
    for (const pack of this.packs) if (pack.atStart) pack.open("high");
  }

  async mesh(file: string, priority: FetchPriority): Promise<Uint8Array<ArrayBuffer> | null> {
    const pack = this.opened(file) ?? (await this.chosen(file, priority));
    if (pack === null) return null;
    if (priority === "high") pack.hurry();
    const mesh = await pack.read(file);
    for (const each of this.packs) each.forget(file);
    return mesh;
  }

  setPriority(file: string, priority: FetchPriority): void {
    const wanted = this.wanted.get(file);
    if (wanted !== undefined) wanted.priority = priority;
    else if (priority === "high") this.opened(file)?.hurry();
  }

  private opened(file: string): MeshPack | null {
    return this.packs.find((pack) => pack.holds(file)) ?? null;
  }

  private chosen(file: string, priority: FetchPriority): Promise<MeshPack | null> {
    return new Promise((choose) => {
      if (this.wanted.size === 0) queueMicrotask(this.choosePacks);
      this.wanted.set(file, { priority, choose });
    });
  }

  private readonly choosePacks = (): void => {
    for (;;) {
      const pack = this.mostWanted();
      if (pack === null) break;
      const covered = [...this.wanted].filter(([file]) => pack.meshes.has(file));
      pack.open(covered.some(([, { priority }]) => priority === "high") ? "high" : "low");
      for (const [file, { choose }] of covered) {
        this.wanted.delete(file);
        choose(pack);
      }
    }
    for (const { choose } of this.wanted.values()) choose(null);
    this.wanted.clear();
  };

  private mostWanted(): MeshPack | null {
    let best: MeshPack | null = null;
    let most = 0;
    for (const pack of this.packs) {
      let count = 0;
      for (const file of this.wanted.keys()) if (pack.meshes.has(file)) count++;
      if (count < pack.meshes.size * LEAST_WANTED_SHARE) continue;
      const smaller = best !== null && count === most && pack.meshes.size < best.meshes.size;
      if (count > most || smaller) {
        best = pack;
        most = count;
      }
    }
    return best;
  }
}
