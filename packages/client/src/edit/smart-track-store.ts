import { injectable } from "inversify";

export interface ISmartTrackStore {
  load(): boolean;
  save(on: boolean): void;
}

const STORAGE_KEY = "brr.smart-track";
const ON = "on";
const OFF = "off";

@injectable()
export class LocalStorageSmartTrackStore implements ISmartTrackStore {
  load(): boolean {
    try {
      return globalThis.localStorage?.getItem(STORAGE_KEY) !== OFF;
    } catch {
      return true;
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
