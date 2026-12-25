import { injectable } from "inversify";

export type ScrollGesture = "zoom" | "pan";
export type ScrollChoice = "auto" | ScrollGesture;

export interface ViewPreferences {
  readonly shadows: boolean | null;
  readonly scroll: ScrollChoice | null;
}

const NO_VIEW_PREFERENCES: ViewPreferences = { shadows: null, scroll: null };

export interface IViewPreferencesStore {
  load(): ViewPreferences;
  save(changed: Partial<ViewPreferences>): void;
}

const STORAGE_KEY = "brr.view";

function readViewPreferences(raw: string | null): ViewPreferences {
  if (raw === null) return NO_VIEW_PREFERENCES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return NO_VIEW_PREFERENCES;
  }
  if (typeof parsed !== "object" || parsed === null) return NO_VIEW_PREFERENCES;
  const shadows = "shadows" in parsed ? parsed.shadows : null;
  const scroll = "scroll" in parsed ? parsed.scroll : null;
  return {
    shadows: typeof shadows === "boolean" ? shadows : null,
    scroll: scroll === "auto" || scroll === "zoom" || scroll === "pan" ? scroll : null,
  };
}

function storedViewPreferences(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

@injectable()
export class LocalStorageViewPreferencesStore implements IViewPreferencesStore {
  load(): ViewPreferences {
    return readViewPreferences(storedViewPreferences());
  }

  save(changed: Partial<ViewPreferences>): void {
    const preferences = { ...this.load(), ...changed };
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      return;
    }
  }
}
