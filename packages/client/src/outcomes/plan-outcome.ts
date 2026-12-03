import {
  regionContext,
  type LduRect,
  type PlanChange,
  type PlanRegion,
  type PlanTable,
} from "@brr/domain";
import type { Change, Reason, Subject } from "@brr/schema/outcome";
import { REASON, SUBJECT } from "./outcome-codes.ts";
import type { OutcomeAction } from "./outcome-text.ts";

export interface PlanBox {
  readonly subject: Subject;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

export interface PlanEditOutcome {
  readonly action: OutcomeAction;
  readonly changes: ReadonlyArray<Change>;
  readonly reasons: ReadonlyArray<Reason>;
}

interface MovedTable {
  readonly region: PlanRegion;
  readonly before: PlanTable;
}

function sameRect(a: PlanTable["rect"], b: PlanTable["rect"]): boolean {
  return a.x === b.x && a.z === b.z && a.width === b.width && a.depth === b.depth;
}

function movedTables(change: PlanChange): MovedTable[] {
  const moved: MovedTable[] = [];
  for (const after of change.after.regions) {
    const before = change.before.regions.find((region) => region.id === after.id);
    if (!before) continue;
    for (const table of before.footprint.tables) {
      const now = after.footprint.tables.find((candidate) => candidate.id === table.id);
      if (now && !sameRect(now.rect, table.rect)) moved.push({ region: before, before: table });
    }
  }
  return moved;
}

function overlaps(box: PlanBox, rect: LduRect): boolean {
  return (
    rect.minX < box.maxX && box.minX < rect.maxX && rect.minZ < box.maxZ && box.minZ < rect.maxZ
  );
}

function surfacesOf(regions: ReadonlyArray<PlanRegion>): LduRect[] {
  return regions.flatMap((region) => regionContext(region).tables.map((table) => table.surface));
}

function tableSurface(region: PlanRegion, id: string): LduRect | null {
  return regionContext(region).tables.find((table) => table.id === id)?.surface ?? null;
}

function tableSubject(table: PlanTable): Subject {
  return { kind: SUBJECT.table, id: table.id, name: table.name };
}

function tablesIn(state: PlanChange["before"]): Map<string, PlanTable> {
  return new Map(
    state.regions.flatMap((region) => region.footprint.tables.map((table) => [table.id, table])),
  );
}

function tableCountChange(change: PlanChange): PlanEditOutcome | null {
  const before = tablesIn(change.before);
  const after = tablesIn(change.after);
  const added = [...after.values()].filter((table) => !before.has(table.id));
  const removed = [...before.values()].filter((table) => !after.has(table.id));
  if (added.length > 0 && removed.length === 0) {
    return {
      action: { name: "Add", done: "Added" },
      changes: added.map((table) => ({ kind: "added", subject: tableSubject(table) })),
      reasons: [],
    };
  }
  if (removed.length > 0 && added.length === 0) {
    return {
      action: { name: "Remove", done: "Removed" },
      changes: removed.map((table) => ({ kind: "removed", subject: tableSubject(table) })),
      reasons: [],
    };
  }
  return null;
}

export function planEditOutcome(
  change: PlanChange,
  boxes: ReadonlyArray<PlanBox>,
): PlanEditOutcome | null {
  const moved = movedTables(change);
  if (moved.length === 0) return tableCountChange(change);
  const surfacesAfter = surfacesOf(change.after.regions);
  const leftOff = boxes.filter(
    (box) =>
      moved.some(({ region, before }) => {
        const was = tableSurface(region, before.id);
        return was !== null && overlaps(box, was);
      }) && !surfacesAfter.some((surface) => overlaps(box, surface)),
  );
  const tables = moved.map(({ before }) => tableSubject(before));
  return {
    action: { name: "Move", done: "Moved" },
    changes: tables.map((subject) => ({ kind: "moved", subject })),
    reasons:
      leftOff.length === 0
        ? []
        : [{ code: REASON.leftOffTables, subjects: leftOff.map((box) => box.subject) }],
  };
}
