import type { BundleModelEntry } from "@brr/schema/bundle";

export interface LibraryShelf {
  readonly id: string;
  readonly label: string;
}

export interface ShelvedModel extends Pick<BundleModelEntry, "vehicles" | "trackPieces"> {
  readonly set?: { readonly theme?: ReadonlyArray<string> | undefined } | null | undefined;
}

const THEME_SHELF = "theme:";
const STATIONS: LibraryShelf = { id: "stations", label: "Stations" };
const TRAINS: LibraryShelf = { id: "trains", label: "Trains" };
export const YOUR_MODELS: LibraryShelf = { id: "yours", label: "Your models" };
export const OTHER_SETS: LibraryShelf = { id: "other", label: "Other sets" };
export const MODEL_KINDS: ReadonlySet<string> = new Set(["station", "train"]);
const SHELVES_BEFORE_THEMES: ReadonlyArray<LibraryShelf> = [YOUR_MODELS];
const SHELVES_AFTER_THEMES: ReadonlyArray<LibraryShelf> = [STATIONS, TRAINS, OTHER_SETS];

function themeKey(theme: ReadonlyArray<string>): string {
  return JSON.stringify(theme);
}

function carriesRailway(model: ShelvedModel): boolean {
  return model.vehicles > 0 || model.trackPieces > 0;
}

function shelfOf(model: ShelvedModel, railwayThemes: ReadonlySet<string>): LibraryShelf {
  if (model.vehicles > 0) return TRAINS;
  const theme = model.set?.theme;
  if (model.trackPieces > 0 || (theme !== undefined && railwayThemes.has(themeKey(theme)))) {
    return STATIONS;
  }
  const root = theme?.[0];
  return root === undefined ? OTHER_SETS : { id: `${THEME_SHELF}${root}`, label: root };
}

export function bundleShelving(
  models: ReadonlyArray<ShelvedModel>,
): (model: ShelvedModel) => LibraryShelf {
  const railwayThemes = new Set(
    models.flatMap((model) => {
      const theme = model.set?.theme;
      return theme !== undefined && carriesRailway(model) ? [themeKey(theme)] : [];
    }),
  );
  return (model) => shelfOf(model, railwayThemes);
}

function rank(shelf: LibraryShelf): number {
  const before = SHELVES_BEFORE_THEMES.findIndex(({ id }) => id === shelf.id);
  if (before >= 0) return before - SHELVES_BEFORE_THEMES.length - 1;
  return SHELVES_AFTER_THEMES.findIndex(({ id }) => id === shelf.id);
}

export function compareShelves(a: LibraryShelf, b: LibraryShelf): number {
  return rank(a) - rank(b) || a.label.localeCompare(b.label, "en");
}
