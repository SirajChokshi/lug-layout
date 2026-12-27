import type { CreditsView, ImportedModelCredit } from "../credits/credits-view.ts";
import type { ModelCredit } from "../scene/viewer-scene.ts";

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
