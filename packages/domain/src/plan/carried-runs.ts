import { STUD_LDU } from "@brr/math";
import {
  type CoverageContext,
  type PlanIssue,
  type PlanPlacement,
  type PlanRegionContext,
  type RunsGate,
} from "./plan-rules.ts";
import { RECT_FLOATS } from "./plan-shape.ts";
import { ALONG_X, EDGE_FLOATS, SEAM_FLOATS, SEAM_PAIR } from "./plan-table-edges.ts";
import type { TrackOutline } from "./track-outline.ts";

export const RUN_CLEAR = 0;
export const RUN_UNDECIDED = 2;

export interface RunFrameInput {
  readonly frame: Float64Array;
  readonly runs: Float64Array;
  body: Float64Array;
  bodyRevision: number;
}

export interface RunMove {
  readonly axis: number;
  readonly by: number;
}

export interface RunSeamVerdict {
  readonly verdict: number;
  readonly towardLow: number;
  readonly towardHigh: number;
}

export interface RunVerdict {
  readonly offTables: number;
  readonly entirelyOff: boolean;
  readonly seams: ReadonlyArray<RunSeamVerdict>;
  readonly moves: ReadonlyArray<boolean>;
}

export interface RunScene {
  readonly tables: Float64Array;
  readonly reachLdu: number;
  readonly seams: Float64Array;
}

export interface RunFrameLookup {
  verdict(scene: RunScene, moves: ReadonlyArray<RunMove>): RunVerdict | null;
}

export interface CarriedRuns extends RunsGate {
  readonly input: RunFrameInput;
  lookup: RunFrameLookup | null;
  bound: boolean;
  geometry: Float64Array;
  disconnected: number[];
}

const NONE: ReadonlyArray<RunMove> = [];
const ONE_TOP = "If these tables are one fixed top, mark them as one top under Tables.";
const scenes = new WeakMap<CoverageContext, RunScene>();

const NO_BODY = Float64Array.of(0);
const BODY_MIN_X = 0;
const BODY_MIN_Z = 2;
const BODY_MAX_X = 3;
const BODY_MAX_Z = 5;

export function carriedRuns(input: Pick<RunFrameInput, "frame" | "runs">): CarriedRuns {
  const owned: RunFrameInput = { ...input, body: NO_BODY, bodyRevision: 0 };
  const runs: CarriedRuns = {
    input: owned,
    lookup: null,
    bound: false,
    geometry: NO_BODY,
    disconnected: [],
    allows(coverage, axis, move) {
      const scene = scenes.get(coverage);
      if (scene === undefined || runs.lookup === null) return false;
      return runs.lookup.verdict(scene, [{ axis, by: move }])?.moves[0] === true;
    },
  };
  return runs;
}

export function runScene(ctx: PlanRegionContext): RunScene {
  const known = scenes.get(ctx.coverage);
  if (known !== undefined) return known;
  const tables = new Float64Array(ctx.coverage.surfaces.length * 4);
  ctx.coverage.surfaces.forEach((table, k) => {
    tables.set([table.minX, table.minZ, table.maxX, table.maxZ], k * 4);
  });
  const edges = ctx.seams.edges;
  const seams = new Float64Array((edges.length / SEAM_FLOATS) * EDGE_FLOATS);
  for (let k = 0; k < edges.length; k += SEAM_FLOATS) {
    seams.set(edges.subarray(k, k + EDGE_FLOATS), (k / SEAM_FLOATS) * EDGE_FLOATS);
  }
  const scene = { tables, reachLdu: ctx.coverage.reachLdu, seams };
  scenes.set(ctx.coverage, scene);
  return scene;
}

function runsOf(placement: PlanPlacement): CarriedRuns | null {
  const runs = placement.carried?.runs as CarriedRuns | null | undefined;
  return runs ?? null;
}

function pushOutline(out: number[], outline: TrackOutline): void {
  const { edges, pose, ends } = outline;
  for (const coefficient of pose.position) out.push(Number(coefficient));
  out.push(pose.heading);
  out.push(edges.x.length);
  for (let k = 0; k < edges.x.length; k++) out.push(edges.x[k] ?? 0, edges.z[k] ?? 0);
  out.push(edges.from.length);
  for (let k = 0; k < edges.from.length; k++) {
    out.push(edges.from[k] ?? 0, edges.to[k] ?? 0, edges.weight[k] ?? 0);
  }
  out.push(ends.length);
  for (const end of ends) {
    for (const coefficient of end.position) out.push(Number(coefficient));
    out.push(end.heading);
  }
}

function bodyGeometry(placement: PlanPlacement): Float64Array {
  const carried = placement.carried ?? null;
  const outlines = carried?.outlines ?? [];
  const out: number[] = [1, outlines.length];
  for (const outline of outlines) pushOutline(out, outline);
  const anchor = placement.anchor ?? { x: 0, z: 0 };
  const footing = placement.shape?.footing;
  if (footing !== undefined && footing.length > 0) {
    out.push(1, footing.length / RECT_FLOATS);
    for (let k = 0; k < footing.length; k += RECT_FLOATS) {
      out.push(
        (footing[k] ?? Number.NaN) + anchor.x,
        (footing[k + 1] ?? Number.NaN) + anchor.z,
        (footing[k + 2] ?? Number.NaN) + anchor.x,
        (footing[k + 3] ?? Number.NaN) + anchor.z,
      );
    }
  } else if (carried === null) {
    const { box } = placement;
    out.push(1, 1, box.minX, box.minZ, box.maxX, box.maxZ);
  } else if (carried.bodyBox !== null) {
    const box = carried.bodyBox;
    out.push(
      1,
      1,
      box[BODY_MIN_X] ?? Number.NaN,
      box[BODY_MIN_Z] ?? Number.NaN,
      box[BODY_MAX_X] ?? Number.NaN,
      box[BODY_MAX_Z] ?? Number.NaN,
    );
  } else {
    out.push(0);
  }
  return Float64Array.from(out);
}

function writeBody(runs: CarriedRuns): void {
  const { geometry, disconnected } = runs;
  const body = new Float64Array(geometry.length + 1 + disconnected.length);
  body.set(geometry);
  body[geometry.length] = disconnected.length / 2;
  body.set(disconnected, geometry.length + 1);
  runs.input.body = body;
  runs.input.bodyRevision++;
}

function bindBody(runs: CarriedRuns, placement: PlanPlacement): void {
  if (runs.bound) return;
  runs.bound = true;
  runs.geometry = bodyGeometry(placement);
  writeBody(runs);
}

function connectionRefusals(
  ctx: PlanRegionContext,
  runs: CarriedRuns,
  placement: PlanPlacement,
  verdict: RunVerdict,
): boolean {
  const keeps = placement.keepsConnections ?? null;
  if (keeps === null) return false;
  const { edges } = ctx.seams;
  let changed = false;
  for (let k = 0; k < edges.length; k += SEAM_FLOATS) {
    const seam = verdict.seams[k / SEAM_FLOATS];
    if (seam === undefined || seam.verdict === RUN_CLEAR) continue;
    const axis = edges[k] ?? 0;
    for (const by of [seam.towardLow, seam.towardHigh]) {
      if (!Number.isFinite(by)) continue;
      const kept = axis === ALONG_X ? keeps(0, by) : keeps(by, 0);
      if (kept) continue;
      runs.disconnected.push(axis, by);
      changed = true;
    }
  }
  if (changed) writeBody(runs);
  return changed;
}

export function placementRunVerdict(
  ctx: PlanRegionContext,
  placement: PlanPlacement,
): RunVerdict | null {
  const runs = runsOf(placement);
  if (runs === null) return null;
  bindBody(runs, placement);
  const scene = runScene(ctx);
  const verdict = runs.lookup?.verdict(scene, NONE) ?? null;
  if (verdict === null) return null;
  if (connectionRefusals(ctx, runs, placement, verdict)) {
    return runs.lookup?.verdict(scene, NONE) ?? null;
  }
  return verdict;
}

function studs(count: number): string {
  return `${count} ${count === 1 ? "stud" : "studs"}`;
}

function offTableMessage(ctx: PlanRegionContext, subject: string, verdict: RunVerdict): string {
  if (verdict.offTables === RUN_UNDECIDED) {
    return `${subject} is within its run frame's identification residual of a table edge; whether it overhangs can't be decided.`;
  }
  const reach = `${subject} overhangs the tables: part of its outline is more than ${ctx.region.maxOverhangMm} mm past the edge of every table.`;
  return verdict.entirelyOff ? `${reach} It is entirely off the tables.` : reach;
}

function moveClause(seam: RunSeamVerdict, low: string, high: string): string {
  if (seam.verdict === RUN_UNDECIDED) {
    return "It is within its run frame's identification residual of the seam, so whether it crosses can't be decided.";
  }
  const offers = [
    { count: -seam.towardLow / STUD_LDU, table: low },
    { count: seam.towardHigh / STUD_LDU, table: high },
  ]
    .filter((offer) => Number.isFinite(offer.count))
    .toSorted((a, b) => a.count - b.count);
  const [nearest, other] = offers;
  if (nearest === undefined) return "No move keeps track on the tables.";
  const first = `Move it ${studs(nearest.count)} toward "${nearest.table}"`;
  if (other === undefined) return `${first}.`;
  return `${first} or ${other.count === 1 ? studs(1) : other.count} toward "${other.table}".`;
}

export function addRunIssues(
  ctx: PlanRegionContext,
  placement: PlanPlacement,
  out: PlanIssue[],
): void {
  const verdict = placementRunVerdict(ctx, placement);
  if (verdict === null) return;
  const subject = `Track carried by ${placement.label}`;
  const own = out.filter(
    (issue) => issue.placements.length === 1 && issue.placements[0] === placement.key,
  );
  const blank = {
    overhangMm: 0,
    overhangShownMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
  };
  if (verdict.offTables !== RUN_CLEAR && !own.some((issue) => issue.rule === "trackOffTable")) {
    const seamAt = out.findIndex(
      (issue) =>
        issue.rule === "trackSeam" &&
        issue.placements.length === 1 &&
        issue.placements[0] === placement.key,
    );
    const off: PlanIssue = {
      rule: "trackOffTable",
      severity: "error",
      placements: [placement.key],
      message: offTableMessage(ctx, subject, verdict),
      ...blank,
      entirelyOffTables: verdict.entirelyOff,
    };
    if (seamAt < 0) out.push(off);
    else out.splice(seamAt, 0, off);
  }
  const reported = own.filter((issue) => issue.rule === "trackSeam");
  const { edges, pairs, sides } = ctx.seams;
  const crossed: string[] = [];
  const clauses: string[] = [];
  let undecided = true;
  for (let k = 0; k < edges.length; k += SEAM_FLOATS) {
    const seam = verdict.seams[k / SEAM_FLOATS];
    if (seam === undefined || seam.verdict === RUN_CLEAR) continue;
    const index = edges[k + SEAM_PAIR] ?? -1;
    const pair = pairs[index];
    const side = sides[index];
    if (pair === undefined || side === undefined || crossed.includes(pair)) continue;
    if (reported.some((issue) => issue.message.includes(pair))) continue;
    crossed.push(pair);
    undecided &&= seam.verdict === RUN_UNDECIDED;
    clauses.push(moveClause(seam, side.low, side.high));
  }
  if (crossed.length === 0) return;
  const moves =
    clauses.length === 1
      ? (clauses[0] ?? "")
      : clauses.map((text, i) => `Between ${crossed[i] ?? ""}: ${text}`).join(" ");
  out.push({
    rule: "trackSeam",
    severity: "error",
    placements: [placement.key],
    message: undecided
      ? `${subject} lies by the seam between tables ${crossed.join("; ")}. ${moves}`
      : `${subject} stands across the seam between tables ${crossed.join("; ")}; a seam must fall between placements. ${moves} ${ONE_TOP}`,
    ...blank,
  });
}

export function decodeRunVerdict(out: Float64Array): RunVerdict | null {
  let at = 0;
  const offTables = out[at++] ?? Number.NaN;
  const entirelyOff = out[at++] === 1;
  const seamCount = out[at++] ?? -1;
  if (seamCount < 0) return null;
  const seams: RunSeamVerdict[] = [];
  for (let k = 0; k < seamCount; k++) {
    seams.push({
      verdict: out[at] ?? Number.NaN,
      towardLow: out[at + 1] ?? Number.NaN,
      towardHigh: out[at + 2] ?? Number.NaN,
    });
    at += 3;
  }
  const moveCount = out[at++] ?? -1;
  if (moveCount < 0 || at + moveCount !== out.length) return null;
  const moves: boolean[] = [];
  for (let k = 0; k < moveCount; k++) moves.push(out[at++] === 1);
  return { offTables, entirelyOff, seams, moves };
}

export function encodeRunInput(
  scene: RunScene,
  moves: ReadonlyArray<RunMove>,
  input: RunFrameInput,
): Float64Array {
  const head = 1 + scene.tables.length + 1 + 1 + scene.seams.length + 1 + moves.length * 2;
  const out = new Float64Array(head + input.frame.length + input.runs.length + input.body.length);
  let at = 0;
  out[at++] = scene.tables.length / 4;
  out.set(scene.tables, at);
  at += scene.tables.length;
  out[at++] = scene.reachLdu;
  out[at++] = scene.seams.length / EDGE_FLOATS;
  out.set(scene.seams, at);
  at += scene.seams.length;
  out[at++] = moves.length;
  for (const move of moves) {
    out[at++] = move.axis;
    out[at++] = move.by;
  }
  out.set(input.frame, at);
  out.set(input.runs, at + input.frame.length);
  out.set(input.body, at + input.frame.length + input.runs.length);
  return out;
}
