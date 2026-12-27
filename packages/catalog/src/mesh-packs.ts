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
  private readonly reading = new Map<string, MeshPack>();

  constructor(refs: ReadonlyArray<MeshPackRef>, source: MeshPackSource) {
    this.packs = refs.map((ref) => new MeshPack(ref, source));
  }

  openAtStart(): void {
    for (const pack of this.packs) if (pack.atStart) pack.open("high");
  }

  async mesh(file: string, priority: FetchPriority): Promise<Uint8Array<ArrayBuffer> | null> {
    const pack = this.joined(file, priority) ?? (await this.chosen(file, priority));
    const mesh = pack === null ? null : await pack.read(file);
    this.reading.delete(file);
    for (const each of this.packs) each.forget(file);
    return mesh;
  }

  setPriority(file: string, priority: FetchPriority): void {
    const wanted = this.wanted.get(file);
    if (wanted !== undefined) wanted.priority = priority;
    else if (priority === "high") this.reading.get(file)?.hurry();
  }

  private joined(file: string, priority: FetchPriority): MeshPack | null {
    const pack = this.packs.find((each) => each.holds(file));
    if (pack === undefined) return null;
    this.reading.set(file, pack);
    if (priority === "high") pack.hurry();
    return pack;
  }

  private chosen(file: string, priority: FetchPriority): Promise<MeshPack | null> {
    return new Promise((choose) => {
      if (this.wanted.size === 0) setTimeout(this.choosePacks, 0);
      this.wanted.set(file, { priority, choose });
    });
  }

  private readonly choosePacks = (): void => {
    this.choosePacksFor("high");
    this.choosePacksFor("low");
  };

  private choosePacksFor(priority: FetchPriority): void {
    const asked = new Set<string>();
    for (const [file, wanted] of this.wanted) if (wanted.priority === priority) asked.add(file);
    for (let pack = this.mostAsked(asked); pack !== null; pack = this.mostAsked(asked)) {
      pack.open(priority);
      for (const file of pack.meshes) {
        asked.delete(file);
        this.readFrom(pack, file);
      }
    }
    for (const file of asked) this.readFrom(null, file);
  }

  private readFrom(pack: MeshPack | null, file: string): void {
    const wanted = this.wanted.get(file);
    if (wanted === undefined) return;
    this.wanted.delete(file);
    if (pack !== null) this.reading.set(file, pack);
    wanted.choose(pack);
  }

  private mostAsked(asked: ReadonlySet<string>): MeshPack | null {
    let best: MeshPack | null = null;
    let most = 0;
    for (const pack of this.packs) {
      let count = 0;
      for (const file of asked) if (pack.meshes.has(file)) count++;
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
