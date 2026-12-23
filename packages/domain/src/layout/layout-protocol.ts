import type { ModelTrackPiece } from "../connect/model-connectors.ts";
import type { PartInstances } from "../connect/submodel-frames.ts";
import type {
  KernelClosureBegin,
  KernelClearance,
  KernelClosureStatus,
  KernelGuideway,
  KernelKit,
  KernelLadder,
  KernelLaidPiece,
  KernelTrainSection,
  KernelPose,
  LayoutPluginInfo,
  RoadCellVolumes,
  RoadPlacedBox,
} from "../layout-kernel.ts";
import type { RoadSurface } from "../road-joins.ts";
import type { PartSolid, StudSolid } from "../solid-contact.ts";
import type { TrackEnd } from "../track/end-gaps.ts";
import type { NetworkMember } from "../track/track-network.ts";
import type { BodyFacts, TableColumns } from "./kernel-search-world.ts";
import type { KernelVolumesShape } from "../layout-kernel.ts";

export const SOLID_MATRIX_WORDS = 12;

export const LAYOUT_EDIT = {
  add: 1,
  remove: 2,
  insertFixed: 3,
  removeFixed: 4,
  clear: 5,
  bridgesChanged: 6,
  pinModels: 7,
  settleWithdrawn: 8,
  cancelWalk: 9,
  ownerTop: 10,
} as const;

export type LayoutEditOp = (typeof LAYOUT_EDIT)[keyof typeof LAYOUT_EDIT];

export const LAYOUT_BATCH = { edit: 0, ask: 1 } as const;

export const LAYOUT_ASK = {
  aim: 1,
  check: 2,
  accepts: 3,
  evaluate: 4,
  restingOn: 5,
  stranded: 6,
  holdingMates: 7,
  matedPartners: 8,
  partnersReaching: 9,
  partnersOfConnectors: 10,
  connections: 11,
  keepsConnectionsMoved: 12,
  overlapOf: 13,
  standsOnTable: 14,
  holeCount: 15,
  holeProposals: 16,
  trackEndCount: 17,
  trackEndPropose: 18,
  networkAmong: 19,
  networkRefs: 20,
  trackEndMiss: 21,
  trackFitMiss: 22,
  solidsCross: 23,
  roadFit: 24,
  roadOverlap: 25,
  roadDescribe: 26,
  roadSnaps: 27,
  roadResting: 28,
  roadLift: 29,
  roadReport: 30,
  snap: 31,
  snapJoins: 32,
  hover: 33,
  roadRefill: 34,
  holeTip: 35,
  seam: 36,
  roadStreetSides: 37,
  roadsParts: 38,
} as const;

export const CONNECTOR_KIND_NAMES = ["track.end"] as const;
export const SNAP_LATTICE_NAMES = ["track", "quarter-turn"] as const;

export type ConnectorCall =
  | { readonly op: "clear" }
  | { readonly op: "place"; readonly placement: number; readonly words: Int32Array }
  | { readonly op: "hold"; readonly lattice: number; readonly words: Int32Array };

export type LayoutAskOp = (typeof LAYOUT_ASK)[keyof typeof LAYOUT_ASK];

export interface ShapeDefinitions {
  readonly caps: ReadonlyArray<number>;
  readonly slides: ReadonlyArray<boolean>;
  readonly sectionCounts: ReadonlyArray<number>;
  readonly codes: ReadonlyArray<number>;
  readonly sizes: ReadonlyArray<number>;
  readonly lengths: ReadonlyArray<number>;
  readonly groups: ReadonlyArray<string>;
  readonly widestMale?: ReadonlyArray<number>;
  readonly widestFemale?: ReadonlyArray<number>;
}

export interface StagedModel {
  readonly count: number;
  readonly shape: Uint16Array;
  readonly gender: Uint8Array;
  readonly source: Uint8Array;
  readonly status: Uint8Array;
  readonly origin: Int32Array;
  readonly axis: Int8Array;
  readonly instance: Uint32Array;
  readonly instanceStart: Int32Array;
  readonly trackEndCount: number;
  readonly track: StagedTrack;
}

export interface StagedTrack {
  readonly pieceCount: number;
  readonly pieceInstance: Int32Array;
  readonly pieceRun: Int32Array;
  readonly pieceYPlates: Int32Array;
  readonly pieceEndStart: Int32Array;
  readonly piecePosition: Int32Array;
  readonly pieceHeading: Int32Array;
  readonly runCount: number;
  readonly endHeading: Uint8Array;
  readonly endPosition: Int32Array;
  readonly endYPlates: Int32Array;
  readonly endInstance: Int32Array;
}

export interface StagedBody {
  readonly volumes: Uint32Array;
  readonly volumeShape: KernelVolumesShape;
  readonly cells: StagedCells;
  readonly body: Uint32Array;
  readonly rest: Uint32Array;
  readonly restTops: number;
  readonly restBlocks: number;
}

export interface StagedCells {
  readonly count: number;
  readonly cellX: Int32Array;
  readonly cellZ: Int32Array;
  readonly bottomLdu: Int32Array;
  readonly topLdu: Int32Array;
  readonly minCellX: number;
  readonly minCellZ: number;
  readonly maxCellX: number;
  readonly maxCellZ: number;
}

export interface BodyDefinition {
  readonly body: number;
  readonly model: number;
  readonly item: string;
  readonly facts: BodyFacts;
  readonly staged: StagedBody;
  readonly stagedModel: StagedModel;
}

export interface ModelDefinition {
  readonly model: number;
  readonly tables: ReadonlyArray<TableColumns | null>;
  readonly instances: PartInstances;
  readonly trackEnds: ReadonlyArray<TrackEnd>;
  readonly trackPieces: ReadonlyArray<ModelTrackPiece>;
  readonly staged: StagedModel;
}

export type SolidFacts = Omit<PartSolid, "primitives">;

export interface LayoutFacts {
  readonly firstShape: number;
  readonly shapes: ShapeDefinitions;
  readonly models: ReadonlyArray<ModelDefinition>;
  readonly bodies: ReadonlyArray<BodyDefinition>;
  readonly primitives: ReadonlyArray<StudSolid> | null;
  readonly solids: ReadonlyArray<{ readonly part: number; readonly solid: SolidFacts }>;
}

export type ClosureCall =
  | { readonly op: "clearanceNew"; readonly handle: number }
  | { readonly op: "clearanceTruncate"; readonly handle: number; readonly count: number }
  | {
      readonly op: "clearanceAdd";
      readonly handle: number;
      readonly outlines: ReadonlyArray<Float64Array>;
    }
  | { readonly op: "clearanceDrop"; readonly handle: number }
  | { readonly op: "kitNew"; readonly handle: number; readonly kit: KernelKit }
  | { readonly op: "kitDrop"; readonly handle: number }
  | { readonly op: "begin"; readonly job: number; readonly begin: KernelClosureBegin }
  | { readonly op: "advance"; readonly job: number; readonly budget: number }
  | { readonly op: "answer"; readonly job: number; readonly supported: boolean }
  | { readonly op: "drop"; readonly job: number };

export type RoadCall =
  | { readonly op: "surface"; readonly key: number; readonly surface: RoadSurface }
  | { readonly op: "cells"; readonly key: number; readonly volumes: RoadCellVolumes }
  | {
      readonly op: "body";
      readonly key: number;
      readonly boxes: ArrayLike<number>;
      readonly count: number;
      readonly road: boolean;
    }
  | { readonly op: "dropBody"; readonly key: number }
  | {
      readonly op: "place";
      readonly id: number;
      readonly body: number;
      readonly pose: KernelPose;
      readonly box: RoadPlacedBox;
    }
  | { readonly op: "unplace"; readonly id: number }
  | { readonly op: "unplaceAll" }
  | {
      readonly op: "add";
      readonly id: number;
      readonly surface: number;
      readonly x: number;
      readonly z: number;
      readonly yLdu: number;
      readonly rot: number;
    }
  | { readonly op: "remove"; readonly id: number }
  | { readonly op: "clear" }
  | {
      readonly op: "touch";
      readonly minCellX: number;
      readonly minCellZ: number;
      readonly maxCellX: number;
      readonly maxCellZ: number;
    }
  | {
      readonly op: "view";
      readonly view: number;
      readonly exempt: ReadonlyArray<number>;
      readonly carryLdu: number;
    }
  | { readonly op: "dropView"; readonly view: number };

export type EnvelopeCall =
  | { readonly op: "guideway"; readonly handle: number; readonly guideway: KernelGuideway }
  | {
      readonly op: "envelope";
      readonly handle: number;
      readonly guideway: number;
      readonly sections: ReadonlyArray<KernelTrainSection>;
    }
  | {
      readonly op: "check";
      readonly handle: number;
      readonly job: number;
      readonly boxes: Float64Array;
      readonly count: number;
      readonly budget: number;
      readonly units: number;
    }
  | {
      readonly op: "outline";
      readonly handle: number;
      readonly job: number;
      readonly stepLdu: number;
      readonly pairs: number;
    }
  | { readonly op: "dropGuideway"; readonly handle: number }
  | { readonly op: "dropEnvelope"; readonly handle: number };

export type EnvelopeReply =
  | {
      readonly kind: "guideway";
      readonly handle: number;
      readonly refused: ReadonlyArray<number>;
      readonly failed: string | null;
    }
  | {
      readonly kind: "envelope";
      readonly handle: number;
      readonly made: boolean;
      readonly failed: string | null;
    }
  | { readonly kind: "clearance"; readonly job: number; readonly verdict: KernelClearance }
  | { readonly kind: "outline"; readonly job: number; readonly segments: Float64Array };

export interface ClosureStepped {
  readonly kind: "closureStep";
  readonly job: number;
  readonly status: KernelClosureStatus;
  readonly query: Int32Array;
  readonly run: ReadonlyArray<number>;
  readonly blocker: number;
}

export type LayoutRequest =
  | { readonly kind: "closure"; readonly call: ClosureCall }
  | { readonly kind: "roads"; readonly call: RoadCall }
  | { readonly kind: "envelopes"; readonly call: EnvelopeCall }
  | { readonly kind: "connectors"; readonly call: ConnectorCall }
  | { readonly kind: "facts"; readonly facts: LayoutFacts }
  | { readonly kind: "laid"; readonly members: ReadonlyArray<NetworkMember> }
  | { readonly kind: "engine"; readonly call: EngineCall }
  | { readonly kind: "pins"; readonly tables: ReadonlyArray<TableColumns> }
  | { readonly kind: "batch"; readonly words: Float64Array; readonly count: number }
  | { readonly kind: "recycle"; readonly words: Float64Array };

export type LayoutReply =
  | {
      readonly kind: "ready";
      readonly protocol: number;
      readonly plugins: ReadonlyArray<LayoutPluginInfo>;
      readonly kinds: Readonly<Record<string, number | null>>;
      readonly lattices: Readonly<Record<string, number | null>>;
    }
  | { readonly kind: "failed"; readonly reason: string }
  | {
      readonly kind: "pinned";
      readonly keys: ReadonlyArray<number | null>;
    }
  | {
      readonly kind: "answer";
      readonly op: LayoutAskOp;
      readonly generation: number;
      readonly args: Float64Array;
      readonly argCount: number;
      readonly answer: Float64Array;
      readonly answerCount: number;
      readonly firstShape: number;
      readonly shapes: ShapeDefinitions | null;
      readonly error: unknown;
    }
  | {
      readonly kind: "walked";
      readonly walk: number;
      readonly answer: Float64Array;
      readonly answerCount: number;
    }
  | Hovered
  | { readonly kind: "alive" }
  | { readonly kind: "recycle"; readonly words: Float64Array }
  | ClosureStepped
  | EnvelopeReply
  | EngineReply;

export const HOVER_REPLY = { answers: 0, lifted: 1, followUp: 2, header: 3 } as const;
export const HOVER_FOLLOW = { none: 0, now: 1, later: 2 } as const;

export interface Hovered {
  readonly kind: "hovered";
  readonly generation: number;
  readonly words: Float64Array;
  readonly count: number;
  readonly firstShape: number;
  readonly shapes: ShapeDefinitions | null;
  readonly error: unknown;
}

export type EngineCall =
  | {
      readonly op: "supportSet";
      readonly node: number;
      readonly anchored: boolean;
      readonly holders: Uint32Array;
    }
  | { readonly op: "supportRemove"; readonly node: number }
  | { readonly op: "supportClear" }
  | { readonly op: "supportReplace"; readonly node: number }
  | { readonly op: "supportSettle" }
  | {
      readonly op: "studdedRest";
      readonly ticket: number;
      readonly tops: number;
      readonly outline: Float64Array;
      readonly cells: Uint32Array;
    }
  | { readonly op: "ladder"; readonly ticket: number; readonly ladder: KernelLadder };

export type EngineReply =
  | {
      readonly kind: "support";
      readonly reheld: ReadonlyArray<number>;
      readonly settled: ReadonlyArray<number>;
    }
  | { readonly kind: "studdedRest"; readonly ticket: number; readonly rests: boolean }
  | {
      readonly kind: "ladder";
      readonly ticket: number;
      readonly laid: ReadonlyArray<KernelLaidPiece>;
    };
