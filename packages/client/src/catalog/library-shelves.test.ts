import type { BundleModelEntry } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { bundleShelving, compareShelves } from "./library-shelves.ts";

type Model = Pick<BundleModelEntry, "role" | "set" | "vehicles" | "trackPieces">;

function set(...theme: string[]): Model["set"] {
  return { name: "a set", year: 2001, theme, source: "synthetic" };
}

const models: ReadonlyArray<readonly [string, Model]> = [
  ["monorail", { set: set("Space", "Monorail"), vehicles: 2, trackPieces: 0 }],
  ["monorail station", { set: set("Space", "Monorail"), vehicles: 0, trackPieces: 0 }],
  ["moon base", { set: set("Space", "Base"), vehicles: 0, trackPieces: 0 }],
  ["drawbridge crossing", { set: set("Castle", "Kingdom"), vehicles: 0, trackPieces: 3 }],
  ["village inn", { set: set("Castle", "Village"), vehicles: 0, trackPieces: 0 }],
  ["module with track", { set: null, role: "mils-module", vehicles: 0, trackPieces: 4 }],
  ["loose model", { set: null, vehicles: 0, trackPieces: 0 }],
];

it("shelves models by their own rolling stock and track, then by the Rebrickable theme they share with them, else by their root theme, with no theme names known in advance", () => {
  const shelfOf = bundleShelving(models.map(([, model]) => model));
  const shelved = models.map(([name, model]) => [name, shelfOf(model)] as const);

  expect(shelved.map(([name, shelf]) => [name, shelf.label])).toEqual([
    ["monorail", "Trains"],
    ["monorail station", "Stations"],
    ["moon base", "Space"],
    ["drawbridge crossing", "Stations"],
    ["village inn", "Castle"],
    ["module with track", "Modules"],
    ["loose model", "Other sets"],
  ]);
  const shelves = new Map(shelved.map(([, shelf]) => [shelf.id, shelf]));
  expect([...shelves.values()].toSorted(compareShelves).map((shelf) => shelf.label)).toEqual([
    "Castle",
    "Space",
    "Stations",
    "Trains",
    "Modules",
    "Other sets",
  ]);
});
