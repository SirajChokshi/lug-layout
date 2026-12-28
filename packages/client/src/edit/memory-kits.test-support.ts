import type { Decoded } from "@brr/schema/decode";
import type { KitIndexEntry, WorldVersionEntry } from "@brr/schema/world";
import type { StoredWorld } from "@brr/storage";

export abstract class MemoryKits {
  private readonly saved = new Map<
    string,
    Array<{ entry: WorldVersionEntry; world: StoredWorld }>
  >();

  abstract read(id: string): Promise<Decoded<StoredWorld>>;

  peek(id: string): Promise<Decoded<StoredWorld>> {
    return this.read(id);
  }

  async saveVersion(id: string, name: string): Promise<WorldVersionEntry> {
    const world = await this.read(id);
    if (!world.ok) throw new Error("the version wasn't saved");
    const versions = this.saved.get(id) ?? [];
    const entry = { version: (versions.at(-1)?.entry.version ?? 0) + 1, name, savedAt: 0 };
    this.saved.set(id, [...versions, { entry, world: world.value }]);
    return entry;
  }

  async removeVersion(id: string, version: number): Promise<void> {
    this.saved.set(
      id,
      (this.saved.get(id) ?? []).filter(({ entry }) => entry.version !== version),
    );
  }

  async versions(id: string): Promise<ReadonlyArray<WorldVersionEntry>> {
    return (this.saved.get(id) ?? []).map(({ entry }) => entry);
  }

  async readVersion(id: string, version: number): Promise<Decoded<StoredWorld>> {
    const found = this.saved.get(id)?.find(({ entry }) => entry.version === version);
    return found
      ? { ok: true, value: found.world }
      : { ok: false, issues: [{ path: `version ${version}`, message: "is not stored" }] };
  }

  private readonly stored = new Map<string, { kit: KitIndexEntry; archive: Uint8Array }>();
  private readonly sets = new Map<string, unknown>();
  private readonly pictures = new Map<string, unknown>();

  async relist(): Promise<null> {
    return null;
  }

  async relistStored(): Promise<void> {}

  async readReadablePart(): Promise<null> {
    return null;
  }

  async sheetSets(id: string): Promise<unknown> {
    return this.sets.get(id);
  }

  async putSheetSets(id: string, sets: unknown): Promise<void> {
    this.sets.set(id, sets);
  }

  async picture(id: string): Promise<unknown> {
    return this.pictures.get(id);
  }

  async putPicture(id: string, picture: unknown): Promise<void> {
    this.pictures.set(id, picture);
  }

  private readonly histories = new Map<string, unknown>();

  async undoHistory(id: string): Promise<unknown> {
    return this.histories.get(id);
  }

  async putUndoHistory(id: string, history: unknown): Promise<void> {
    this.histories.set(id, structuredClone(history));
  }

  async kits(): Promise<ReadonlyArray<KitIndexEntry>> {
    return [...this.stored.values()].map(({ kit }) => kit);
  }

  async kitArchive(id: string): Promise<Uint8Array | undefined> {
    return this.stored.get(id)?.archive;
  }

  async putKit(kit: KitIndexEntry, archive: Uint8Array): Promise<void> {
    this.stored.set(kit.id, { kit, archive });
  }

  async removeKit(id: string): Promise<void> {
    this.stored.delete(id);
  }
}
