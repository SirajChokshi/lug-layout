import type { RoadFit } from "@brr/domain";
import type { RoadPartnerView, RoadSnapState, RoadSnapView } from "./editor.ts";

export interface ShownRoadReadout extends RoadSnapView {
  readonly equalCells: number;
}

export function readsAlike(
  shown: ShownRoadReadout,
  state: RoadSnapState,
  fit: RoadFit,
  overlapping: number,
  partners: ReadonlyArray<RoadPartnerView>,
): boolean {
  return (
    shown.state === state &&
    shown.metCells === fit.metCells &&
    shown.equalCells === fit.equalCells &&
    shown.joinedCells === fit.joinedCells &&
    shown.joinedRoadCells === fit.joinedRoadCells &&
    shown.mismatchedCells === fit.mismatchedCells &&
    shown.overlappingCells === overlapping &&
    shown.partners === partners
  );
}
