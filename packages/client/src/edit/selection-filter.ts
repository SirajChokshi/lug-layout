import type { WorldBox } from "@brr/render";
import type { SelectionMember } from "./selection.ts";

export type SelectKinds = "everything" | "track" | "models";

export type SelectShape = "box" | "side";

export interface SelectionFilter {
  readonly kinds: SelectKinds;
  readonly layer: number | null;
  readonly shape: SelectShape;
}

export const ANY_SELECTION: SelectionFilter = { kinds: "everything", layer: null, shape: "box" };

export const SELECT_KINDS_LABEL: Readonly<Record<SelectKinds, string>> = {
  everything: "Everything",
  track: "Track",
  models: "Models",
};

export type BoxRule = "inside" | "touching" | "side";

type CutAxis = "x" | "z";

export interface CutSide {
  readonly axis: CutAxis;
  readonly at: number;
  readonly sign: 1 | -1;
}

export function kindsTake(kinds: SelectKinds, kind: SelectionMember["kind"]): boolean {
  if (kinds === "track") return kind === "track";
  return kinds !== "models" || kind !== "track";
}

export function filterTakes(
  filter: SelectionFilter,
  kind: SelectionMember["kind"],
  layer: number | null,
): boolean {
  return kindsTake(filter.kinds, kind) && (filter.layer === null || layer === filter.layer);
}

export function cutSideOf(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  minDragLdu: number,
): CutSide | null {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  if (Math.max(Math.abs(dx), Math.abs(dz)) < minDragLdu) return null;
  return Math.abs(dx) >= Math.abs(dz)
    ? { axis: "x", at: fromX, sign: dx > 0 ? 1 : -1 }
    : { axis: "z", at: fromZ, sign: dz > 0 ? 1 : -1 };
}

export function beyondCut(cut: CutSide, box: WorldBox): boolean {
  const centre = cut.axis === "x" ? (box.minX + box.maxX) / 2 : (box.minZ + box.maxZ) / 2;
  return (centre - cut.at) * cut.sign > 0;
}
