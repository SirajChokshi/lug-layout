import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import type { ImportedFile } from "@brr/schema/world";
import { omrErrataOf } from "../catalog/recorded-corrections.ts";
import type { CreditsView, ImportedModelCredit } from "../credits/credits-view.ts";
import type { ModelCredit } from "../scene/viewer-scene.ts";

const AUTHOR_LINES = /^[ \t]*0[ \t]+Author:[ \t]+(?<stated>\S.*?)[ \t]*$/gmu;
const LICENSE_LINES = /^[ \t]*0[ \t]+!LICENSE[ \t]+(?<stated>\S.*?)[ \t]*$/gmu;

export function creditsForExport(
  view: CreditsView,
  placed: ReadonlyArray<ModelCredit>,
  imported: ReadonlyArray<ImportedModelCredit>,
): CreditsView {
  const placedSets = new Set(placed.map((credit) => credit.name));
  return {
    ...view,
    sets: view.sets.filter((set) => placedSets.has(set.name)),
    generated: [],
    correctedOmrFiles: [],
    imported,
  };
}

function statedIn(text: string, lines: RegExp): ReadonlyArray<string> {
  return [...new Set([...text.matchAll(lines)].flatMap(({ groups }) => groups?.["stated"] ?? []))];
}

export async function unloadedModelCredit(
  file: ImportedFile,
  { pinnedOmrErrata }: Pick<CreditsView, "pinnedOmrErrata">,
): Promise<ImportedModelCredit> {
  const text = ldrawFileText(file.bytes);
  return {
    name: file.name,
    sha256: file.sha256,
    authors: statedIn(text, AUTHOR_LINES),
    licenses: statedIn(text, LICENSE_LINES),
    loaded: false,
    parts: null,
    errata: await omrErrataOf(file, pinnedOmrErrata),
  };
}
