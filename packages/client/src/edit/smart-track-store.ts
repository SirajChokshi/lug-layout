import { injectable } from "inversify";

export interface ISmartTrackStore {
  load(): boolean;
  save(on: boolean): void;
}

const STORAGE_KEY = "brr.smart-track";
const ON = "on";
const OFF = "off";

export function readSmartTrack(raw: string | null): boolean {
  return raw !== OFF;
}

@injectable()
export class LocalStorageSmartTrackStore implements ISmartTrackStore {
  load(): boolean {
    try {
      return readSmartTrack(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null);
    } catch {
      return readSmartTrack(null);
    }
  }

  save(on: boolean): void {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, on ? ON : OFF);
    } catch {
      return;
    }
  }
}
