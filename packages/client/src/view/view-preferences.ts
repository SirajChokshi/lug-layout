import { injectable } from "inversify";

export interface ViewPreferences {
  readonly shadows: boolean | null;
}

export const NO_VIEW_PREFERENCES: ViewPreferences = { shadows: null };

export interface IViewPreferencesStore {
  load(): ViewPreferences;
  save(preferences: ViewPreferences): void;
}

const STORAGE_KEY = "brr.view";

export function readViewPreferences(raw: string | null): ViewPreferences {
  if (raw === null) return NO_VIEW_PREFERENCES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return NO_VIEW_PREFERENCES;
  }
  if (typeof parsed !== "object" || parsed === null || !("shadows" in parsed)) {
    return NO_VIEW_PREFERENCES;
  }
  return { shadows: typeof parsed.shadows === "boolean" ? parsed.shadows : null };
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

  save(preferences: ViewPreferences): void {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      return;
    }
  }
}
