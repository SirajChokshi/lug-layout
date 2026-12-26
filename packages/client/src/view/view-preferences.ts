import { injectable } from "inversify";
import type { DisplayStyle } from "../ground/table-ground.ts";

export type ScrollGesture = "zoom" | "pan";
export type ScrollChoice = "auto" | ScrollGesture;

export interface ViewPreferences {
  readonly shadows: boolean | null;
  readonly display: DisplayStyle | null;
  readonly scroll: ScrollChoice | null;
}

const NO_VIEW_PREFERENCES: ViewPreferences = { shadows: null, display: null, scroll: null };
const MAX_SRGB = 0xffffff;

function readDisplay(raw: unknown): DisplayStyle | null {
  if (typeof raw !== "object" || raw === null) return null;
  const showStage = "showStage" in raw ? raw.showStage : null;
  const skirt = "skirtSrgb" in raw ? raw.skirtSrgb : null;
  if (typeof showStage !== "boolean") return null;
  if (skirt === null) return { showStage, skirtSrgb: null };
  if (typeof skirt !== "number" || !Number.isInteger(skirt) || skirt < 0 || skirt > MAX_SRGB) {
    return null;
  }
  return { showStage, skirtSrgb: skirt };
}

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
  const scroll = "scroll" in parsed ? parsed.scroll : null;
  return {
    shadows: "shadows" in parsed && typeof parsed.shadows === "boolean" ? parsed.shadows : null,
    display: "display" in parsed ? readDisplay(parsed.display) : null,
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
