import { ldrawColorText } from "@brr/catalog";
import type { UncountedWhy } from "@brr/domain";
import { CUSTOM_PART_NAMESPACE, isCustomPartId } from "@brr/schema/bundle";
import { builderName } from "../outcomes/builder-name.ts";
import type { PartNames } from "./bom-service.ts";

const LDRAW_NAMESPACE = "ldraw:";
const RESERVED_FOLDERS = /^(?:[0-9a-f]{12}\/|brr-custom\/)+/u;
const MOVED_TO_TITLE = "~Moved to ";
const LDRAW_UNLISTED_MARK = "~";

export function isMovedPartTitle(partId: string, title: string): boolean {
  return title.startsWith(MOVED_TO_TITLE) && !isCustomPartId(partId);
}

export function partDisplayTitle(
  partId: string,
  title: string,
  titleOf?: (partId: string) => string | null | undefined,
  show?: (title: string) => string,
): string {
  let shown = title;
  if (!isCustomPartId(partId)) {
    if (title.startsWith(MOVED_TO_TITLE)) {
      const moved = title.slice(MOVED_TO_TITLE.length).trim();
      const current = titleOf?.(`${LDRAW_NAMESPACE}${moved}`)?.replaceAll(/\s+/gu, " ").trim();
      const named = current ? `${moved} ${current}` : moved;
      return `${named} (was ${partId.replace(LDRAW_NAMESPACE, "")})`;
    }
    if (title.startsWith(LDRAW_UNLISTED_MARK)) shown = title.slice(1);
  }
  return show === undefined ? shown : show(shown);
}

export function catalogPartTitle(
  part: { readonly id: string; readonly title: string },
  parts?: () => ReadonlyArray<{ readonly id: string; readonly title: string }>,
): string {
  if (parts === undefined || !isMovedPartTitle(part.id, part.title)) {
    return partDisplayTitle(part.id, part.title);
  }
  return partDisplayTitle(
    part.id,
    part.title,
    (id) => parts().find((candidate) => candidate.id === id)?.title,
  );
}

function customFileName(partId: string): string {
  return partId.slice(CUSTOM_PART_NAMESPACE.length).replace(RESERVED_FOLDERS, "");
}

function tidyTitle(partId: string, title: string | null): string | null {
  if (title === null) return null;
  const tidy = isCustomPartId(partId)
    ? title.replaceAll(/\s+/gu, " ").trim()
    : builderName(isMovedPartTitle(partId, title) ? title : partDisplayTitle(partId, title));
  return tidy === "" ? null : tidy;
}

export function partName(partId: string, writtenTitle: string | null): string {
  return formatPartName(partId, tidyTitle(partId, writtenTitle));
}

function formatPartName(partId: string, title: string | null): string {
  if (isCustomPartId(partId)) {
    const file = customFileName(partId);
    return title === null ? file : `${title} (${file})`;
  }
  const id = partId.startsWith(LDRAW_NAMESPACE) ? partId.slice(LDRAW_NAMESPACE.length) : partId;
  return title === null ? id : `${id} ${title}`;
}

export function partLabel(names: PartNames, partId: string): string {
  return formatPartName(partId, names.part(partId));
}

interface TitledPart {
  readonly id: string;
  readonly title: string;
}

interface PartHolder {
  readonly label: string;
  readonly parts: { readonly count: number; readonly partIndex: Uint16Array };
}

function holdersOf(
  partIndex: number,
  holders: ReadonlyArray<PartHolder | null>,
): ReadonlyArray<string> {
  const labels = new Set<string>();
  for (const holder of holders) {
    if (holder?.parts.partIndex.subarray(0, holder.parts.count).includes(partIndex)) {
      labels.add(holder.label);
    }
  }
  return [...labels];
}

export function partTitles(
  parts: ReadonlyArray<TitledPart>,
  holders: ReadonlyArray<PartHolder | null>,
): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  const sameName = new Map<string, number[]>();
  parts.forEach((part, partIndex) => {
    const title = tidyTitle(part.id, part.title);
    if (title !== null) titles.set(part.id, title);
    if (!isCustomPartId(part.id)) return;
    const name = partName(part.id, title);
    sameName.set(name, [...(sameName.get(name) ?? []), partIndex]);
  });
  for (const twins of sameName.values()) {
    if (twins.length < 2) continue;
    for (const partIndex of twins) {
      const id = parts[partIndex]?.id ?? "";
      const files = holdersOf(partIndex, holders);
      if (files.length === 0) continue;
      const from = `from ${files.join(", ")}`;
      const title = titles.get(id);
      titles.set(id, title === undefined ? from : `${title} ${from}`);
    }
  }
  return titles;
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
  pieceOfPart: "a piece of a hose, chain or other part, not a part on its own, so it isn't counted",
  unknownColour: "in a colour LDraw doesn't define, so these aren't drawn or counted",
};
