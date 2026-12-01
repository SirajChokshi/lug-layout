import type { CreditsView, ImportedModelCredit } from "../credits/credits-view.ts";
import type { ModelCredit } from "../scene/viewer-scene.ts";

export function creditsForWorld(
  view: CreditsView,
  placed: ReadonlyArray<ModelCredit>,
): CreditsView {
  const placedSets = new Set(placed.map((credit) => credit.name));
  return {
    ...view,
    sets: view.sets.filter((set) => placedSets.has(set.name)),
    generated: [],
  };
}

export function creditsForPlan(
  view: CreditsView,
  placed: ReadonlyArray<ModelCredit>,
  imported: ReadonlyArray<ImportedModelCredit>,
): CreditsView {
  return { ...creditsForWorld(view, placed), imported };
}
