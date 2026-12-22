import type { KitIndexEntry } from "@brr/schema/world";

export class MemoryKits {
  private readonly stored = new Map<string, { kit: KitIndexEntry; archive: Uint8Array }>();
  private readonly sets = new Map<string, unknown>();
  private readonly pictures = new Map<string, unknown>();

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
