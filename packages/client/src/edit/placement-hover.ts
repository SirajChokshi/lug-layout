import type { LatticePose } from "@brr/domain";
import type { Reason, Subject } from "@brr/schema/outcome";
import type { RailMismatch } from "./track-drag.ts";

export type ConnectorGender = "male" | "female";

export type SectionProfile = "round" | "axle" | "square" | "flare" | "finger" | "sphere" | "box";

export interface ConnectorSectionView {
  readonly profile: SectionProfile;
  readonly sizeLdu: number;
  readonly lengthLdu: number;
}

export interface ConnectorKindView {
  readonly gender: ConnectorGender;
  readonly slides: boolean;
  readonly stud: boolean;
  readonly sections: ReadonlyArray<ConnectorSectionView>;
}

export interface PlacedModelView {
  readonly id: string;
  readonly item: string;
  readonly label: string;
  readonly pose: LatticePose;
  readonly hiddenLayer?: Subject;
}

export interface HoverMateCount {
  readonly kind: ConnectorKindView;
  readonly partnerKinds: ReadonlyArray<ConnectorKindView>;
  readonly connectors: number;
  readonly seatable: number;
  readonly joints: number;
  readonly jointIds: ReadonlySet<number>;
  readonly partners: ReadonlyArray<PlacedModelView>;
  readonly inferred: number;
}

export interface HoverBridgeCount {
  readonly pin: string | null;
  readonly holes: number;
  readonly partners: ReadonlyArray<PlacedModelView>;
  readonly waiting: boolean;
}

export interface HitPiece {
  readonly of: "placed" | "held";
  readonly label: string;
  readonly instance: number;
}

export interface HoverRefusalHit {
  readonly placed: PlacedModelView;
  readonly inTheWay: HitPiece | null;
  readonly part: string;
  readonly partLabel: string;
  readonly wholeModel: boolean;
  readonly hasCopies: boolean;
  readonly cellX: number;
  readonly cellZ: number;
  readonly placedBottomLdu: number;
  readonly placedTopLdu: number;
  readonly heldBottomLdu: number;
  readonly heldTopLdu: number;
}

export type PlacementMode = "assist" | "precise";

export interface MagnetOffset {
  readonly dxLdu: number;
  readonly dzLdu: number;
  readonly dyPlates: number;
  readonly distanceLdu: number;
}

export interface AssistNeighbourhood {
  readonly ldu: number;
  readonly cells: number;
  readonly plates: number;
}

export interface TrackMissed {
  readonly trackMiss: ReadonlyArray<Reason>;
  readonly trackFit: LatticePose | null;
}

export interface SeamShortfall {
  readonly partner: PlacedModelView | null;
  readonly pinsMet: number;
  readonly pinPlaces: number;
  readonly endsJoined: number;
  readonly endsMissed: number;
  readonly missSource: "near" | "pinned";
  readonly missAlongLdu: number;
  readonly missAsideLdu: number;
  readonly missPlates: number;
}

export interface TrackMixed {
  readonly mixedRails: RailMismatch;
}

export interface PlacementHover {
  readonly pose: LatticePose;
  readonly accepted: boolean;
  readonly hit: HoverRefusalHit | null;
  readonly mates: ReadonlyArray<HoverMateCount>;
  readonly joints: number;
  readonly bridges: ReadonlyArray<HoverBridgeCount>;
  readonly lifted: boolean;
  readonly restsOn: ReadonlyArray<PlacedModelView>;
  readonly lifts: ReadonlyArray<PlacedModelView>;
  readonly refills?: number | undefined;
  readonly replacesTrack?: number | undefined;
  readonly turnBlocksSnap: boolean;
  readonly turnMates: ReadonlyArray<HoverMateCount>;
  readonly turnJoints: number;
  readonly turnRot: number;
  readonly mode: PlacementMode;
  readonly magnetised: boolean;
  readonly magnet: MagnetOffset;
  readonly assistNeighbourhood: AssistNeighbourhood;
  readonly settled: boolean;
  readonly turnSettled: boolean;
  readonly trackEnds: number;
  readonly trackJoins: number;
  readonly trackMiss?: ReadonlyArray<Reason>;
  readonly trackFit?: LatticePose | null;
  readonly seam?: ReadonlyArray<SeamShortfall>;
  readonly mixedRails?: RailMismatch;
}

export interface LeftJoinView {
  readonly placed: PlacedModelView;
  readonly joints: number;
}

export const NO_BRIDGES: ReadonlyArray<HoverBridgeCount> = [];

export function distinctJoints(
  mates: ReadonlyArray<{ readonly jointIds: Iterable<number> }>,
): number {
  const seen = new Set<number>();
  for (const mate of mates) {
    for (const joint of mate.jointIds) seen.add(joint);
  }
  return seen.size;
}

export function fittedBridges(bridges: ReadonlyArray<HoverBridgeCount>): number {
  let holes = 0;
  for (const bridge of bridges) if (bridge.pin !== null) holes += bridge.holes;
  return holes;
}
