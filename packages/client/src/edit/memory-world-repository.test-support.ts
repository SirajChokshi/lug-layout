import type { Decoded } from "@brr/schema/decode";
import {
  noteShardEntry,
  shardEntry,
  shardName,
  worldManifest,
  type NoteShardV2,
  type WorldHeader,
  type WorldIndexEntry,
  type WorldShardV2,
} from "@brr/schema/world";
import type {
  ImportName,
  LibraryImport,
  StoredImport,
  StoredNames,
  StoredWorld,
  StoredWorldCheck,
  WorldChange,
} from "@brr/storage";
import { MemoryKits } from "./memory-kits.test-support.ts";

interface MemoryWorld {
  header: WorldHeader;
  readonly shards: Map<string, WorldShardV2>;
  readonly notes: Map<string, NoteShardV2>;
}

const UNWATCHED = (): void => undefined;

function emptyWorld(header: WorldHeader): MemoryWorld {
  return { header, shards: new Map(), notes: new Map() };
}

export class MemoryWorlds extends MemoryKits {
  private readonly worlds = new Map<string, MemoryWorld>();
  private readonly deleted = new Set<string>();
  private readonly imports = new Map<string, LibraryImport>();
  private nextId = 1;

  storedPlacements(): number {
    let count = 0;
    for (const world of this.worlds.values()) {
      for (const shard of world.shards.values()) count += shard.placements.length;
    }
    return count;
  }

  private entry(id: string, world: MemoryWorld): WorldIndexEntry {
    const manifest = worldManifest(world.header, [...world.shards.values()].map(shardEntry));
    return {
      id,
      name: world.header.name,
      placements: manifest.placements,
      track: manifest.track,
      shards: manifest.shards.length,
      savedAt: 0,
    };
  }

  seed(header: WorldHeader): WorldIndexEntry {
    const id = `world-${this.nextId++}`;
    const world = emptyWorld(header);
    this.worlds.set(id, world);
    return this.entry(id, world);
  }

  async list(): Promise<ReadonlyArray<WorldIndexEntry>> {
    return [...this.worlds].map(([id, world]) => this.entry(id, world));
  }

  async checkStored(id: string, imports: Iterable<string>): Promise<StoredWorldCheck> {
    const stored = this.worlds.has(id);
    return {
      listed: stored,
      manifest: stored,
      missingImports: [...imports].filter((sha256) => !this.imports.has(sha256)),
    };
  }

  watchStored(): () => void {
    return UNWATCHED;
  }

  async create(
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
  ): Promise<WorldIndexEntry> {
    const { id } = this.seed(header);
    return this.save(id, { header, put: shards, drop: [], putNotes: notes, dropNotes: [] });
  }

  async restore(
    id: string,
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
  ): Promise<WorldIndexEntry> {
    this.worlds.set(id, emptyWorld(header));
    this.deleted.delete(id);
    return this.save(id, { header, put: shards, drop: [], putNotes: notes, dropNotes: [] });
  }

  async read(id: string): Promise<Decoded<StoredWorld>> {
    const world = this.worlds.get(id);
    if (!world) return { ok: false, issues: [{ path: id, message: "is not stored" }] };
    const shards = [...world.shards.values()];
    const notes = [...world.notes.values()];
    const manifest = worldManifest(world.header, shards.map(shardEntry), notes.map(noteShardEntry));
    return { ok: true, value: { id, manifest, shards, notes } };
  }

  async save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
    const world = this.worlds.get(id) ?? emptyWorld(change.header);
    world.header = change.header;
    for (const superChunk of change.drop) world.shards.delete(shardName(superChunk));
    for (const shard of change.put) world.shards.set(shardName(shard.superChunk), shard);
    for (const superChunk of change.dropNotes) world.notes.delete(shardName(superChunk));
    for (const shard of change.putNotes) world.notes.set(shardName(shard.superChunk), shard);
    this.worlds.set(id, world);
    return this.entry(id, world);
  }

  async remove(id: string): Promise<void> {
    this.worlds.delete(id);
  }

  async tombstone(id: string): Promise<void> {
    this.deleted.add(id);
  }

  async tombstoned(id: string): Promise<boolean> {
    return this.deleted.has(id);
  }

  async untombstone(id: string): Promise<void> {
    this.deleted.delete(id);
  }

  async putImportedFiles(files: ReadonlyArray<LibraryImport>): Promise<void> {
    for (const file of files) this.imports.set(file.sha256, file);
  }

  async importedFile(sha256: string): Promise<StoredImport | undefined> {
    return this.imports.get(sha256);
  }

  async importNames(files: ReadonlyArray<ImportName>): Promise<StoredNames> {
    const stored = new Map(
      files.flatMap(({ sha256 }) => {
        const file = this.imports.get(sha256);
        return file ? [[sha256, file] as const] : [];
      }),
    );
    const names = new Set([...files, ...stored.values()].map(({ name }) => name));
    const all = [...this.imports.values()];
    return {
      stored,
      taken: new Map(
        [...names].map((name) => [
          name,
          all.flatMap((file) => (file.name === name ? [file.number] : [])),
        ]),
      ),
    };
  }

  async shardFiles(): Promise<never[]> {
    return [];
  }
}
