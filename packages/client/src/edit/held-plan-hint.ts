export type HeldPlanHint =
  | { readonly kind: "overhang"; readonly mm: number }
  | { readonly kind: "trackOverhang" }
  | { readonly kind: "offTables" }
  | { readonly kind: "obstacle" }
  | { readonly kind: "seam" }
  | { readonly kind: "reach" }
  | { readonly kind: "planEdge" }
  | { readonly kind: "train"; readonly train: string; readonly proved: boolean };

export const NO_HELD_PLAN_HINTS: ReadonlyArray<HeldPlanHint> = [];

function hintPhrase(hint: HeldPlanHint): string {
  switch (hint.kind) {
    case "overhang":
      return `overhang the tables by ${hint.mm} mm`;
    case "trackOverhang":
      return "overhang the tables";
    case "offTables":
      return "stand off the tables";
    case "obstacle":
      return "stand over an obstacle";
    case "seam":
      return "stand across a table seam";
    case "reach":
      return "be out of reach";
    case "planEdge":
      return "cross the plan's edge";
    case "train":
      return hint.proved ? `block ${hint.train}` : `possibly block ${hint.train}`;
    default: {
      const unhandled: never = hint;
      throw new Error(`unhandled plan hint ${String(unhandled)}`);
    }
  }
}

export function heldPlanText(hints: ReadonlyArray<HeldPlanHint>): string {
  const phrases = hints.map(hintPhrase);
  const last = phrases.pop();
  if (last === undefined) return "";
  return phrases.length === 0 ? `would ${last}` : `would ${phrases.join(", ")} and ${last}`;
}
