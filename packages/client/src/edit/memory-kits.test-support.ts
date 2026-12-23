import type { KitIndexEntry } from "@brr/schema/world";

export class MemoryKits {
  private readonly stored = new Map<string, { kit: KitIndexEntry; archive: Uint8Array }>();
  private readonly sets = new Map<string, unknown>();

  async sheetSets(id: string): Promise<unknown> {
    return this.sets.get(id);
  }

  async putSheetSets(id: string, sets: unknown): Promise<void> {
    this.sets.set(id, sets);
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
