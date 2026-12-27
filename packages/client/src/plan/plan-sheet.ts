import type { IssueSeverity, LduRect, OutlineRing, TableTop } from "@brr/domain";
import type { AisleSide, ObstacleKind } from "@brr/schema/world";
import type { PlanRowSegment } from "./plan-service.ts";
import type { SheetColourPatch } from "../sheets/glyph-colours.ts";
import type { PlacementIssue } from "./issue-labels.ts";
import type { IssueTally } from "./plan-verdict.ts";

export interface SheetPlacement {
  readonly identity?: string;
  readonly number: number;
  readonly name: string;
  readonly label: string;
  readonly parts: number;
  readonly segment: PlanRowSegment;
  readonly rings: ReadonlyArray<OutlineRing>;
  readonly top: number;
  readonly colours: ReadonlyArray<SheetColourPatch>;
  readonly issue: PlacementIssue | null;
  readonly acrossTables?: ReadonlyArray<string>;
}

interface SheetObstacle {
  readonly name: string;
  readonly rect: LduRect;
  readonly kind: ObstacleKind;
}

interface SheetAisle {
  readonly name: string;
  readonly rect: LduRect;
  readonly side: AisleSide;
}

export interface SheetPartsList {
  readonly placements: number;
  readonly vehicles: number;
  readonly parts: number;
  readonly lines: number;
  readonly uncounted: number;
}

export interface SheetProblem {
  readonly severity: IssueSeverity;
  readonly message: string;
  readonly placements: ReadonlyArray<SheetPlacement>;
}

export interface SheetVerdict {
  readonly buildable: boolean;
  readonly issues: IssueTally;
  readonly unmeasured: number;
  readonly waitingChecks: number;
  readonly notChecked: ReadonlyArray<string>;
  readonly unchecked: string | null;
  readonly problems: ReadonlyArray<SheetProblem>;
}

export interface SheetEvent {
  readonly title: string | null;
  readonly author: string | null;
  readonly club: string | null;
  readonly event: string | null;
  readonly venue: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly comment: string | null;
}

interface SheetZone {
  readonly kind: "zone";
  readonly name: string;
  readonly owner: string | null;
  readonly color: string;
  readonly outline: ReadonlyArray<readonly [number, number]>;
  readonly textElsewhere?: true;
}

interface SheetLabel {
  readonly kind: "text";
  readonly text: string;
  readonly color: string;
  readonly x: number;
  readonly z: number;
  readonly rot: number;
  readonly heightLdu: number;
}

interface SheetRuler {
  readonly kind: "ruler";
  readonly color: string;
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  readonly length: string;
  readonly textElsewhere?: true;
}

interface SheetLegend {
  readonly kind: "legend";
  readonly title: string | undefined;
  readonly x: number;
  readonly z: number;
  readonly entries: ReadonlyArray<{ readonly color: string; readonly label: string }>;
  readonly textElsewhere?: true;
}

export type SheetNote = SheetZone | SheetLabel | SheetRuler | SheetLegend;

export interface SheetTable extends TableTop {
  readonly broughtBy?: string;
}

export interface PlanSheet {
  readonly name: string;
  readonly event: SheetEvent | null;
  readonly originX: number;
  readonly originZ: number;
  readonly room: LduRect;
  readonly rooms: ReadonlyArray<LduRect>;
  readonly tables: ReadonlyArray<SheetTable>;
  readonly obstacles: ReadonlyArray<SheetObstacle>;
  readonly aisles: ReadonlyArray<SheetAisle>;
  readonly roadway: ReadonlyArray<LduRect>;
  readonly ramps: ReadonlyArray<ReadonlyArray<OutlineRing>>;
  readonly placements: ReadonlyArray<SheetPlacement>;
  readonly notes: ReadonlyArray<SheetNote>;
  readonly partsList: SheetPartsList | null;
  readonly verdict: SheetVerdict;
  readonly tableShortfalls: ReadonlyArray<string>;
  readonly disclaimer: string;
}
