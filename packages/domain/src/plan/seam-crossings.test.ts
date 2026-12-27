import { expect, it, vi } from "vitest";
import type { CoverageKernel } from "../kernel-cover.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { COVER_SEAMS, stageModelTable } from "../layout-kernel.ts";
import { KernelShapesTable } from "../layout/kernel-search-world.ts";
import type { LayoutReply } from "../layout/layout-protocol.ts";
import { LayoutSession } from "../layout/layout-session.ts";
import {
  ALONG_X,
  ALONG_Z,
  EDGE_AXIS,
  EDGE_LINE,
  SEAM_FLOATS,
  tableSeams,
  type NamedSurface,
  type TableSeams,
} from "./plan-table-edges.ts";
import { RECT_FLOATS } from "./plan-shape.ts";
import {
  askedSeams,
  crossedSeams,
  crossesAnySeam,
  movesClearOfSeams,
  type AskedSeams,
} from "./seam-crossings.ts";

const TABLE_LDU = 640;
const COLUMNS = 6;
const ROWS = 5;
const FOOTPRINTS = 2_000;
const SLACKS = [0, 10, 5, 0.1 + 0.2, Number.MIN_VALUE];

const kernel = freshLayoutKernel();
const holder: CoverageKernel = { kernel };

const hall = tableSeams(
  Array.from({ length: COLUMNS * ROWS }, (_, n): NamedSurface => {
    const minX = (n % COLUMNS) * TABLE_LDU;
    const minZ = Math.floor(n / COLUMNS) * TABLE_LDU;
    return {
      name: `Table ${n}`,
      surface: { minX, minZ, maxX: minX + TABLE_LDU, maxZ: minZ + TABLE_LDU },
    };
  }),
);

function lcg(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * below);
  };
}

function footprintAt(next: (below: number) => number): Float64Array {
  const footprint = new Float64Array((1 + next(3)) * RECT_FLOATS);
  const nudges = [0, 0, 0, 0.3, -0.3];
  for (let at = 0; at < footprint.length; at += RECT_FLOATS) {
    const corner = () => next(COLUMNS * 64) * 10 + (nudges[next(nudges.length)] ?? 0);
    const [x, z] = [corner(), corner()];
    footprint.set([x, z, x + next(40) * 10, z + next(40) * 10], at);
  }
  return footprint;
}

function alone(seams: TableSeams, seam: number, move = 0): AskedSeams {
  const edges = seams.edges.slice(seam, seam + SEAM_FLOATS);
  edges[EDGE_LINE] = (edges[EDGE_LINE] ?? Number.NaN) - move;
  return askedSeams({ ...seams, edges }, holder);
}

it("names the seams a footprint crosses, the same ones as when each seam is asked about alone", () => {
  const next = lcg(11);
  const seen = { none: 0, one: 0, more: 0 };
  for (let k = 0; k < FOOTPRINTS; k++) {
    const slackLdu = SLACKS[next(SLACKS.length)] ?? 0;
    const seams = askedSeams({ ...hall, slackLdu }, holder);
    const footprint = footprintAt(next);
    const count = footprint.length / RECT_FLOATS;
    const expected: number[] = [];
    for (let seam = 0; seam < seams.edges.length; seam += SEAM_FLOATS) {
      if (crossesAnySeam(alone(seams, seam), footprint, count)) expected.push(seam);
    }
    expect([...crossedSeams(seams, footprint)]).toEqual(expected);
    expect(crossesAnySeam(seams, footprint, count)).toBe(expected.length > 0);
    seen[expected.length === 0 ? "none" : expected.length === 1 ? "one" : "more"]++;
  }
  expect(Math.min(seen.none, seen.one, seen.more)).toBeGreaterThan(FOOTPRINTS / 20);
});

it("tells which moves clear every seam along an axis, the same ones as with the seams moved instead", () => {
  const next = lcg(12);
  const moves = [-960, -640, -320, -40, -20, -0.3, 20, 40, 60, 340, 660];
  const seen = { clear: 0, across: 0 };
  for (let k = 0; k < FOOTPRINTS / 20; k++) {
    const slackLdu = SLACKS[next(SLACKS.length)] ?? 0;
    const seams = askedSeams({ ...hall, slackLdu }, holder);
    const footprint = footprintAt(next);
    const count = footprint.length / RECT_FLOATS;
    for (const axis of [ALONG_X, ALONG_Z]) {
      const clears = movesClearOfSeams(seams, axis, moves, footprint);
      for (const move of moves) {
        let across = false;
        for (let seam = 0; seam < seams.edges.length; seam += SEAM_FLOATS) {
          if (seams.edges[seam + EDGE_AXIS] !== axis) continue;
          if (crossesAnySeam(alone(seams, seam, move), footprint, count)) across = true;
        }
        expect(clears(move)).toBe(!across);
        seen[across ? "across" : "clear"]++;
      }
    }
  }
  expect(Math.min(seen.clear, seen.across)).toBeGreaterThan(100);
});

it("asks nothing about a model without a footprint or a plan without seams", () => {
  const asked = vi.spyOn(kernel, "cover");
  const seams = askedSeams(hall, holder);
  const none = askedSeams(tableSeams([]), holder);
  const footprint = Float64Array.of(600, 100, 700, 200);
  expect(crossesAnySeam(seams, footprint, 0)).toBe(false);
  expect(crossedSeams(seams, new Float64Array(0)).size).toBe(0);
  expect(movesClearOfSeams(seams, ALONG_Z, [20], null)(20)).toBe(true);
  expect(crossesAnySeam(none, footprint, 1)).toBe(false);
  expect(crossedSeams(none, footprint).size).toBe(0);
  expect(movesClearOfSeams(none, ALONG_Z, [20], footprint)(20)).toBe(true);
  expect(asked).not.toHaveBeenCalled();
});
it.each(["direct", "worker"] as const)(
  "returns every crossed seam after the staging buffer was cleared: %s",
  (reader) => {
    const local = freshLayoutKernel();
    const seams = askedSeams(hall, { kernel: local });
    const edges = seams.lines.surfaceEdges;
    const footprint = Float64Array.of(
      TABLE_LDU / 2,
      TABLE_LDU / 2,
      (COLUMNS - 0.5) * TABLE_LDU,
      (ROWS - 0.5) * TABLE_LDU,
    );
    const expected = Array.from(
      { length: seams.edges.length / SEAM_FLOATS },
      (_, seam) => seam * SEAM_FLOATS,
    );
    const replies: LayoutReply[] = [];
    const session = new LayoutSession(
      local,
      (reply) => replies.push(reply),
      () => 0,
    );
    let loaded = false;
    const ask = (rects: Float64Array): number[] => {
      if (reader === "direct") return [...crossedSeams(seams, rects)];
      session.handle({
        kind: "engine",
        call: {
          op: "planCoverage",
          ticket: 1,
          setIds: loaded ? new Uint32Array(0) : Uint32Array.of(1),
          setEdges: loaded ? new Float64Array(0) : edges,
          setStarts: loaded ? Uint32Array.of(0) : Uint32Array.of(0, edges.length),
          covers: Float64Array.of(1, COVER_SEAMS, 1, 0, rects.length, ...rects),
          trackWords: new Uint32Array(0),
          trackWordStarts: Uint32Array.of(0),
          trackFloats: new Float64Array(0),
          trackFloatStarts: Uint32Array.of(0),
        },
      });
      loaded = true;
      const reply = replies.find(
        (candidate) => candidate.kind === "editor" && candidate.answer.op === "planCoverage",
      );
      replies.length = 0;
      if (reply?.kind !== "editor" || reply.answer.op !== "planCoverage")
        throw new Error("the layout worker didn't answer the seam question");
      return Array.from(
        reply.answer.out.slice(0, reply.answer.status[0] ?? 0),
        (seam) => seam * SEAM_FLOATS,
      );
    };

    expect(ask(Float64Array.of(100, 100, 200, 200))).toEqual([]);
    local.modelTable(
      stageModelTable(
        [],
        { count: 0, partIndex: new Int32Array(0), matrices: new Float64Array(0) },
        new KernelShapesTable(),
      ),
    );
    expect(ask(footprint)).toEqual(expected);
  },
);
