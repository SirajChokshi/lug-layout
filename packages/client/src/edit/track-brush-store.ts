import { injectable } from "inversify";

export interface ITrackBrushStore {
  load(): string | null;
  save(brush: string): void;
}

const STORAGE_KEY = "brr.track-brush";

@injectable()
export class LocalStorageTrackBrushStore implements ITrackBrushStore {
  load(): string | null {
    try {
      return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }

  save(brush: string): void {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, brush);
    } catch {
      return;
    }
  }
}
