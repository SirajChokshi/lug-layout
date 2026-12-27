import {
  mmRectInWorld,
  NO_COVERAGE_KERNEL,
  regionContext,
  survivingTables,
  type LduRect,
  type PlanChange,
  type PlanRegion,
  type PlanTable,
} from "@brr/domain";
import type { Change, Reason, Subject } from "@brr/schema/outcome";
import { CHANGE, REASON, SUBJECT } from "./outcome-codes.ts";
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

type TableChange = "moved" | "resized" | "turned";

interface ChangedTable {
  readonly region: PlanRegion;
  readonly before: PlanTable;
  readonly change: TableChange;
}

const TABLE_ACTIONS: Readonly<Record<TableChange, OutcomeAction>> = {
  moved: { name: "Move", done: "Moved" },
  resized: { name: "Resize", done: "Resized" },
  turned: { name: "Turn", done: "Turned" },
};

const MIXED_TABLE_CHANGES: OutcomeAction = { name: "Change", done: "Changed" };

function sameRect(a: LduRect, b: LduRect): boolean {
  return a.minX === b.minX && a.minZ === b.minZ && a.maxX === b.maxX && a.maxZ === b.maxZ;
}

function tableChange(was: LduRect, now: LduRect): TableChange {
  const wasWidth = was.maxX - was.minX;
  const wasDepth = was.maxZ - was.minZ;
  const nowWidth = now.maxX - now.minX;
  const nowDepth = now.maxZ - now.minZ;
  if (nowWidth === wasWidth && nowDepth === wasDepth) return "moved";
  const turnedInPlace =
    now.minX === was.minX &&
    now.minZ === was.minZ &&
    nowWidth === wasDepth &&
    nowDepth === wasWidth;
  return turnedInPlace ? "turned" : "resized";
}

function changedTables(change: PlanChange): ChangedTable[] {
  const changed: ChangedTable[] = [];
  for (const after of change.after.regions) {
    const before = change.before.regions.find((region) => region.id === after.id);
    if (!before) continue;
    for (const [table, now] of survivingTables(before.footprint.tables, after.footprint.tables)) {
      const was = mmRectInWorld(before, table.rect);
      const placed = mmRectInWorld(after, now.rect);
      if (sameRect(was, placed)) continue;
      changed.push({ region: before, before: table, change: tableChange(was, placed) });
    }
  }
  return changed;
}

function changeRecord({ before, change }: ChangedTable): Change {
  const subject = tableSubject(before);
  if (change === "moved") return { kind: "moved", subject };
  const code = change === "resized" ? CHANGE.tableResized : CHANGE.tableTurned;
  return { kind: "extension", code, subjects: [subject] };
}

function tableAction(changed: ReadonlyArray<ChangedTable>): OutcomeAction {
  const [first, ...rest] = changed;
  if (!first || rest.some(({ change }) => change !== first.change)) return MIXED_TABLE_CHANGES;
  return TABLE_ACTIONS[first.change];
}

function overlaps(box: PlanBox, rect: LduRect): boolean {
  return (
    rect.minX < box.maxX && box.minX < rect.maxX && rect.minZ < box.maxZ && box.minZ < rect.maxZ
  );
}

function surfacesOf(regions: ReadonlyArray<PlanRegion>): LduRect[] {
  return regions.flatMap((region) =>
    regionContext(region, NO_COVERAGE_KERNEL).tables.map((table) => table.surface),
  );
}

function tableSurface(region: PlanRegion, id: string): LduRect | null {
  return (
    regionContext(region, NO_COVERAGE_KERNEL).tables.find((table) => table.id === id)?.surface ??
    null
  );
}

function tableSubject(table: PlanTable): Subject {
  return { kind: SUBJECT.table, id: table.id, name: table.name };
}

function tableCountChange(change: PlanChange): PlanEditOutcome | null {
  const added: PlanTable[] = [];
  const removed: PlanTable[] = [];
  for (const region of change.after.regions) {
    const earlier = change.before.regions.find((candidate) => candidate.id === region.id);
    const kept = new Set(
      earlier
        ? survivingTables(earlier.footprint.tables, region.footprint.tables).map(([, now]) => now)
        : [],
    );
    added.push(...region.footprint.tables.filter((table) => !kept.has(table)));
  }
  for (const region of change.before.regions) {
    const later = change.after.regions.find((candidate) => candidate.id === region.id);
    const kept = new Set(
      later
        ? survivingTables(region.footprint.tables, later.footprint.tables).map(([was]) => was)
        : [],
    );
    removed.push(...region.footprint.tables.filter((table) => !kept.has(table)));
  }
  return countChange(added.map(tableSubject), removed.map(tableSubject));
}

function countChange(
  added: ReadonlyArray<Subject>,
  removed: ReadonlyArray<Subject>,
): PlanEditOutcome | null {
  if (added.length > 0 && removed.length === 0) {
    return {
      action: { name: "Add", done: "Added" },
      changes: added.map((subject) => ({ kind: "added", subject })),
      reasons: [],
    };
  }
  if (removed.length > 0 && added.length === 0) {
    return {
      action: { name: "Remove", done: "Removed" },
      changes: removed.map((subject) => ({ kind: "removed", subject })),
      reasons: [],
    };
  }
  return null;
}

function venueSubjects({ footprint }: PlanRegion): Subject[] {
  const { rooms, obstacles, aisles } = footprint;
  return [
    ...rooms.map(({ id, name }) => ({ kind: SUBJECT.room, id, name })),
    ...obstacles.map(({ id, name }) => ({ kind: SUBJECT.obstacle, id, name })),
    ...aisles.map(({ id, name }) => ({ kind: SUBJECT.aisle, id, name })),
  ];
}

function notNamedIn(subjects: ReadonlyArray<Subject>, others: ReadonlyArray<Subject>): Subject[] {
  const unmatched = [...others];
  return subjects.filter(({ kind, name }) => {
    const at = unmatched.findIndex((other) => other.kind === kind && other.name === name);
    if (at >= 0) unmatched.splice(at, 1);
    return at < 0;
  });
}

function venueCountChange(change: PlanChange): PlanEditOutcome | null {
  const added: Subject[] = [];
  const removed: Subject[] = [];
  for (const after of change.after.regions) {
    const before = change.before.regions.find((region) => region.id === after.id);
    if (!before) continue;
    const was = venueSubjects(before);
    const now = venueSubjects(after);
    added.push(...notNamedIn(now, was));
    removed.push(...notNamedIn(was, now));
  }
  return countChange(added, removed);
}

export function planEditOutcome(
  change: PlanChange,
  boxes: ReadonlyArray<PlanBox>,
): PlanEditOutcome | null {
  const changed = changedTables(change);
  if (changed.length === 0) return tableCountChange(change) ?? venueCountChange(change);
  const surfacesAfter = surfacesOf(change.after.regions);
  const leftOff = boxes.filter(
    (box) =>
      changed.some(({ region, before }) => {
        const was = tableSurface(region, before.id);
        return was !== null && overlaps(box, was);
      }) && !surfacesAfter.some((surface) => overlaps(box, surface)),
  );
  return {
    action: tableAction(changed),
    changes: changed.map(changeRecord),
    reasons:
      leftOff.length === 0
        ? []
        : [{ code: REASON.leftOffTables, subjects: leftOff.map((box) => box.subject) }],
  };
}
