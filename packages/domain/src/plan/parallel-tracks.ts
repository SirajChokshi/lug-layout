import { STUD_LDU } from "@brr/math";
import { MODEL_SEGMENT, NO_ROW, TRACK_SEGMENT, type PlanRows } from "./plan-rows.ts";
import type { PlacementKey, PlanIssue } from "./plan-rules.ts";

export interface ParallelTrackOwner {
  readonly carried: boolean;
  readonly source: number;
}

export interface ParallelTrackGroup {
  readonly owners: ReadonlyArray<ParallelTrackOwner>;
  readonly trains: string;
  readonly distanceLdu: number;
  readonly proved: boolean;
}

export type ParallelTrackState =
  | { readonly kind: "noTrains" }
  | { readonly kind: "checking" }
  | { readonly kind: "failed"; readonly reason: string }
  | {
      readonly kind: "checked";
      readonly groups: ReadonlyArray<ParallelTrackGroup>;
      readonly gap: string | null;
    };

export const NO_PARALLEL_TRAINS: ParallelTrackState = { kind: "noTrains" };

export function parallelTrackRows(rows: PlanRows, group: ParallelTrackGroup): number[] {
  const found: number[] = [];
  for (const owner of group.owners) {
    const row = rows.find(owner.carried ? MODEL_SEGMENT : TRACK_SEGMENT, owner.source);
    if (row !== NO_ROW && !found.includes(row)) found.push(row);
  }
  return found;
}

export function parallelTrackIssue(rows: PlanRows, group: ParallelTrackGroup): PlanIssue | null {
  const found = parallelTrackRows(rows, group);
  if (found.length !== new Set(group.owners.map((o) => `${o.carried}:${o.source}`)).size) {
    return null;
  }
  const placements: PlacementKey[] = found.map((row) => rows.keyOf(row));
  const studs = Math.round((group.distanceLdu / STUD_LDU) * 10) / 10;
  const message = group.proved
    ? `Parallel tracks ${studs} studs apart are too close for trains to pass each other: ${group.trains} would hit a train on the neighboring track. Move the tracks farther apart.`
    : `Parallel tracks ${studs} studs apart couldn't be proved clear for ${group.trains} to pass a train on the neighboring track.`;
  return {
    rule: "parallelTrack",
    severity: "warning",
    placements,
    message,
    overhangMm: 0,
    overhangShownMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
  };
}
