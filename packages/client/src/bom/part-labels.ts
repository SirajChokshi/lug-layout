import { ldrawColorText } from "@brr/catalog";
import type { UncountedWhy } from "@brr/domain";
import { CUSTOM_PART_NAMESPACE, isCustomPartId } from "@brr/schema/bundle";
import type { PartNames } from "./bom-service.ts";

const LDRAW_NAMESPACE = "ldraw:";
const RESERVED_FOLDERS = /^(?:[0-9a-f]{12}\/|brr-custom\/)+/u;

function customFileName(partId: string): string {
  return partId.slice(CUSTOM_PART_NAMESPACE.length).replace(RESERVED_FOLDERS, "");
}

export function partLabel(names: PartNames, partId: string): string {
  if (isCustomPartId(partId)) return customFileName(partId);
  const title = names.part(partId);
  const id = partId.startsWith(LDRAW_NAMESPACE) ? partId.slice(LDRAW_NAMESPACE.length) : partId;
  return title === null ? id : `${id} ${title}`;
}

export function colourLabel(names: PartNames, ldrawColor: number): string {
  return names.color(ldrawColor) ?? `LDraw colour ${ldrawColorText(ldrawColor)}`;
}

export const UNCOUNTED_WHY_TEXT: Readonly<Record<UncountedWhy, string>> = {
  drawnInFile: "a shape the file draws itself, not a part you can buy",
  leftOut: "a piece of an imported layout that couldn't be placed, so it isn't counted",
  looseGeometry: "loose shapes outside any part, not something you can buy",
  lsynth: "an LSynth hose or string, listed once rather than per segment",
  notLoaded: "a placement this catalog has no part or colour for, so it isn't counted",
  partNotFound: "a part the import couldn't find or read, so it isn't counted",
  unknownColour: "in a colour LDraw doesn't define, so these aren't drawn or counted",
};
