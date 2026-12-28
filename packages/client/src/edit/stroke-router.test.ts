import { trackKernelFor } from "../layout/layout-module.test-support.ts";
import {
  KernelClearClosure,
  KitOutlines,
  NO_OBSTACLE,
  StrokePath,
  StrokeRouter,
  TrackClearance,
  drawingKit,
  layMoves,
  poseLdu,
  runMoves,
  type ClosureResult,
  type ClosureSite,
  type MoveFrame,
  type FollowedRun,
  type StrokeGoal,
  type StrokeSite,
  type DrawingKit,
  type TrackMove,
  type TrackRun,
} from "@brr/domain";
import {
  HALF_TURN_16,
  ZETA16_ORDER,
  normalizeHeading16,
  pose16,
  zeta16,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import { beforeAll, expect, it, vi } from "vitest";
import { ColorTable } from "../scene/viewer-scene.ts";
import { fixtureBundleLoader } from "./fixture-model.test-support.ts";
import { TrackDrawing } from "./track-drawing.ts";
import { layoutClosuresForTests } from "../layout/layout-module.test-support.ts";

const kernel = await layoutClosuresForTests();
const onKernel = await trackKernelFor();
const [, onClosures] = onKernel;

const STROKE_SPACING_LDU = 10;
const OUT_OF_BUDGET: ClosureResult = { kind: "limit" };

interface Fixture {
  readonly outlines: KitOutlines;
  readonly starts: ReadonlyArray<Pose16>;
  readonly runs: ReadonlyArray<FollowedRun>;
  readonly goals: ReadonlyArray<StrokeGoal>;
  readonly sites: ReadonlyArray<StrokeSite>;
  readonly followStroke: StrokePath;
  readonly joinStrokes: ReadonlyArray<StrokePath>;
}

let fixture: Fixture;
let fixtureKits: ReadonlyArray<{ readonly kit: DrawingKit; readonly outlines: KitOutlines }> = [];

function strokeAlongX(lengthLdu: number): StrokePath {
  const stroke = new StrokePath(0, 0, STROKE_SPACING_LDU);
  for (let x = STROKE_SPACING_LDU; x <= lengthLdu; x += STROKE_SPACING_LDU) stroke.extend(x, 0);
  return stroke;
}

function clearanceOf(rects: ReadonlyArray<ReadonlyArray<number>>): TrackClearance {
  const clearance = new TrackClearance();
  for (const [minX = 0, minZ = 0, maxX = 0, maxZ = 0] of rects) {
    clearance.addRect(minX, minZ, maxX, maxZ);
  }
  return clearance;
}

function site(
  solid: ReadonlyArray<ReadonlyArray<number>>,
  studless: ReadonlyArray<ReadonlyArray<number>>,
): StrokeSite {
  return {
    clearance: clearanceOf(solid),
    support: { studlessTops: clearanceOf(studless), supported: () => false },
    startOwner: NO_OBSTACLE,
  };
}

function endOf(kit: DrawingKit, start: Pose16, run: TrackRun): Pose16 {
  const end = layMoves(start, runMoves(kit, run)).end;
  return pose16(end.position, normalizeHeading16(end.heading + HALF_TURN_16));
}

function straights(count: number): TrackRun {
  return { segments: [{ kind: "straight", count }], pieces: count };
}

function bend(sign: 1 | -1): TrackRun {
  return {
    segments: [
      { kind: "straight", count: 6 },
      { kind: "turn", sign, curves: 2 },
      { kind: "straight", count: 2 },
    ],
    pieces: 10,
  };
}

function strokeAlongRun(kit: DrawingKit, start: Pose16, run: TrackRun): StrokePath {
  const stroke = new StrokePath(0, 0, STROKE_SPACING_LDU);
  runMoves(kit, run).forEach((_, k, moves) => {
    const { x, z } = poseLdu(layMoves(start, moves.slice(0, k + 1)).end);
    stroke.extend(x, z);
  });
  return stroke;
}

function fixedRun(moves: ReadonlyArray<TrackMove>, progressLdu: Float64Array): FollowedRun {
  return { moves, progressLdu, blocked: null, blocker: NO_OBSTACLE, joined: false };
}

beforeAll(async () => {
  const bundle = await fixtureBundleLoader().load("standard", (part) => part.role === "track");
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const { kit } = drawing;
  const outlineById = new Map(drawing.kitParts().map((part) => [part.def.id, part.outline]));
  const outlines = new KitOutlines(kit, (piece) => {
    const outline = outlineById.get(piece.id);
    if (!outline) throw new Error(`${piece.id} has no outline`);
    return outline;
  });
  const systems = new Set(bundle.trackCatalog.pieces.map((piece) => piece.system));
  fixtureKits = [...systems].flatMap((system) => {
    const parts = bundle.trackCatalog.pieces.filter((piece) => piece.system === system);
    const result = drawingKit(
      parts.map((piece) => ({ id: piece.id, connectors: piece.connectors.map((c) => c.pose) })),
    );
    if (result.kind !== "kit") return [];
    const kitOutlines = new KitOutlines(result.kit, (piece) => {
      const outline = outlineById.get(piece.id) ?? outlineById.get(kit.straight.piece.id);
      if (!outline) throw new Error(`${piece.id} has no outline`);
      return outline;
    });
    return [{ kit: result.kit, outlines: kitOutlines }];
  });
  const origin = pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
  const ahead = endOf(kit, origin, straights(1));
  const lengthLdu = outlines.frameFor(kit.straight).lengthLdu;
  const progress = Float64Array.from([0, 1, 2, 3], (k) => k * lengthLdu);
  const leftGoal = endOf(kit, origin, bend(1));
  const lastPiece = [2.75 * lengthLdu, -40, 2.95 * lengthLdu, 40];
  const studlessTop = [2.8 * lengthLdu, -20, 2.9 * lengthLdu, 20];
  fixture = {
    outlines,
    starts: [origin, pose16(ahead.position, origin.heading)],
    runs: [
      fixedRun([kit.straight, kit.straight, kit.straight], progress),
      fixedRun([kit.left, kit.straight, kit.straight], progress),
    ],
    goals: [
      { pose: leftGoal, owner: 0 },
      { pose: leftGoal, owner: NO_OBSTACLE },
      { pose: endOf(kit, origin, bend(-1)), owner: NO_OBSTACLE },
      { pose: endOf(kit, origin, straights(3)), owner: NO_OBSTACLE },
    ],
    sites: [
      site([], []),
      site([[3.2 * lengthLdu, -30, 5.8 * lengthLdu, 30]], []),
      site([lastPiece], [studlessTop]),
    ],
    followStroke: strokeAlongX(3.1 * lengthLdu),
    joinStrokes: [
      strokeAlongX(3 * lengthLdu),
      strokeAlongX(12 * lengthLdu),
      strokeAlongRun(kit, origin, bend(1)),
      strokeAlongRun(kit, origin, bend(-1)),
    ],
  };
});

function wholeSearchOutOfBudget(): ClosureResult {
  return OUT_OF_BUDGET;
}

function followedFields(run: FollowedRun): unknown {
  return {
    moves: [...run.moves],
    progressLdu: [...run.progressLdu],
    blocked: run.blocked,
    blocker: run.blocker,
    joined: run.joined,
  };
}

type Step = readonly [start: number, run: number, goal: number, site: number, stroke: number];

function radices(): Step {
  return [
    fixture.starts.length,
    fixture.runs.length,
    fixture.goals.length,
    fixture.sites.length,
    fixture.joinStrokes.length,
  ];
}

function grayWalk(radix: Step, fastestFirst: ReadonlyArray<number>): ReadonlyArray<Step> {
  const digits = [0, 0, 0, 0, 0];
  const rising = [true, true, true, true, true];
  const snapshot = (): Step => [
    digits[0] ?? 0,
    digits[1] ?? 0,
    digits[2] ?? 0,
    digits[3] ?? 0,
    digits[4] ?? 0,
  ];
  const walk: Step[] = [snapshot()];
  for (;;) {
    let moved = false;
    for (const d of fastestFirst) {
      const value = digits[d] ?? 0;
      const next = rising[d] ? value + 1 : value - 1;
      if (next >= 0 && next < (radix[d] ?? 1)) {
        digits[d] = next;
        moved = true;
        break;
      }
      rising[d] = !rising[d];
    }
    if (!moved) return walk;
    walk.push(snapshot());
  }
}

function rotations(count: number): ReadonlyArray<ReadonlyArray<number>> {
  const digits = Array.from({ length: count }, (_, digit) => digit);
  return digits.map((first) => digits.map((k) => (first + k) % count));
}

function at<T>(list: ReadonlyArray<T>, index: number): T {
  const item = list[index];
  if (item === undefined) throw new RangeError(`no fixture item ${index}`);
  return item;
}

it("a reused router's follow, join and studless scan equal a fresh router's at every step of a one-input-at-a-time walk", () => {
  const reused = new StrokeRouter(fixture.outlines, onClosures);
  const radix = radices();
  const states = radix.reduce((product, r) => product * r, 1);
  const walks = rotations(radix.length).map((order) => grayWalk(radix, order));
  for (const walk of walks) expect(walk).toHaveLength(states);
  for (const [startIndex, runIndex, goalIndex, siteIndex, strokeIndex] of walks.flat()) {
    const start = at(fixture.starts, startIndex);
    const run = at(fixture.runs, runIndex);
    const goal = at(fixture.goals, goalIndex);
    const stepSite = at(fixture.sites, siteIndex);
    const joinStroke = at(fixture.joinStrokes, strokeIndex);
    const fresh = (): StrokeRouter => new StrokeRouter(fixture.outlines, onClosures);
    expect(followedFields(reused.follow(start, fixture.followStroke, stepSite, goal))).toEqual(
      followedFields(fresh().follow(start, fixture.followStroke, stepSite, goal)),
    );
    const join = reused.join(start, joinStroke, run, goal, stepSite, wholeSearchOutOfBudget);
    expect(join).toEqual(
      fresh().join(start, joinStroke, run, goal, stepSite, wholeSearchOutOfBudget),
    );
    expect(reused.join(start, joinStroke, run, goal, stepSite, wholeSearchOutOfBudget)).toBe(join);
    const scan = reused.studlessScan(start, run.moves, stepSite, goal.owner);
    expect(scan).toEqual(fresh().studlessScan(start, run.moves, stepSite, goal.owner));
    expect(reused.studlessScan(start, run.moves, stepSite, goal.owner)).toBe(scan);
  }
});

interface AskedPlacement {
  readonly frame: MoveFrame;
  readonly xStuds: number;
  readonly zStuds: number;
  readonly heading: number;
}

function expectedPlacement(start: Pose16, move: TrackMove): Omit<AskedPlacement, "frame"> {
  const placed = layMoves(start, [move]).placed[0];
  if (!placed) throw new Error(`${move.piece.id} was not laid`);
  const studs = zeta16ToStuds(placed.placement.position);
  return { xStuds: studs.x, zStuds: studs.z, heading: placed.placement.heading };
}

function samePlacement(
  asked: Omit<AskedPlacement, "frame">,
  expected: Omit<AskedPlacement, "frame">,
) {
  return (
    asked.heading === expected.heading &&
    Math.abs(asked.xStuds - expected.xStuds) < 1e-9 &&
    Math.abs(asked.zStuds - expected.zStuds) < 1e-9
  );
}

it("asks whether a model clears with the laid placement of every fixture-kit frame at every heading", () => {
  const covered: string[] = [];
  const expectedCover: string[] = [];
  for (const [k, { kit, outlines }] of fixtureKits.entries()) {
    for (let heading = 0; heading < ZETA16_ORDER; heading++) {
      const start = pose16(zeta16([3n, -2n, 1n, 0n, 1n, 0n, -1n, 2n]), heading);
      const origin = poseLdu(start);
      const asked: AskedPlacement[] = [];
      const solid = clearanceOf([[origin.x - 400, origin.z - 400, origin.x + 400, origin.z + 400]]);
      const blocked: ClosureSite = {
        clearance: solid,
        support: {
          studlessTops: clearanceOf([]),
          supported: () => true,
          clears: (_id, frame, xStuds, zStuds, placedHeading) => {
            asked.push({ frame, xStuds, zStuds, heading: placedHeading });
            return true;
          },
        },
        outlines,
        startOwner: NO_OBSTACLE,
        goalOwner: NO_OBSTACLE,
      };
      for (const [f, frame] of outlines.frames.entries()) {
        const goal = endOf(kit, start, runOf(kit, frame.move));
        const job = onClosures().begin(kit, start, goal, blocked, {
          run: runOf(kit, frame.move),
          fewestPieces: 1,
          withinTurns: [runOf(kit, frame.move)],
        });
        job.advance(Number.MAX_SAFE_INTEGER);
        job.drop();
        const expected = expectedPlacement(start, frame.move);
        const key = `${k}:${f}:${heading}`;
        expectedCover.push(key);
        if (asked.some((one) => one.frame === frame && samePlacement(one, expected))) {
          covered.push(key);
        }
      }
    }
  }
  expect(fixtureKits.length).toBeGreaterThan(0);
  expect(covered).toEqual(expectedCover);
});

function runOf(kit: DrawingKit, move: TrackMove): TrackRun {
  if (move === kit.straight) return straights(1);
  return { segments: [{ kind: "turn", sign: move === kit.left ? 1 : -1, curves: 1 }], pieces: 1 };
}
it("lays a piece across two models that each clear it, asking each once", () => {
  const { outlines, starts, followStroke } = fixture;
  const start = starts[0];
  if (!start) throw new Error("no start");
  const length = outlines.frameFor(outlines.kit.straight).lengthLdu;
  const clearance = clearanceOf([
    [1.2 * length, -10, 1.4 * length, 10],
    [1.5 * length, -10, 1.7 * length, 10],
  ]);
  let asks = 0;
  const base = site([], []);
  const run = new StrokeRouter(outlines, onClosures).follow(start, followStroke, {
    ...base,
    clearance,
    support: {
      ...base.support,
      clears: (id, _frame, _xStuds, _zStuds, _placedHeading, skips) => {
        asks++;
        if (asks > clearance.count) return false;
        skips.push(id);
        return true;
      },
    },
  });
  const clear = new StrokeRouter(outlines, onClosures).follow(start, followStroke, site([], []));
  expect({ moves: run.moves, blocker: run.blocker, asks }).toEqual({
    moves: clear.moves,
    blocker: NO_OBSTACLE,
    asks: 2,
  });
});

it("clears a model of two outline boxes in one ask, from the piece's placement", () => {
  const { outlines, starts, followStroke } = fixture;
  const start = starts[0];
  if (!start) throw new Error("no start");
  const length = outlines.frameFor(outlines.kit.straight).lengthLdu;
  const clearance = clearanceOf([
    [1.2 * length, -10, 1.4 * length, 10],
    [1.5 * length, -10, 1.7 * length, 10],
  ]);
  const asked: number[][] = [];
  const base = site([], []);
  const run = new StrokeRouter(outlines, onClosures).follow(start, followStroke, {
    ...base,
    clearance,
    support: {
      ...base.support,
      clears: (id, frame, xStuds, zStuds, placedHeading, skips) => {
        asked.push([id, outlines.frames.indexOf(frame), xStuds, zStuds, placedHeading]);
        if (asked.length > clearance.count) return false;
        for (let box = 0; box < clearance.count; box++) skips.push(box);
        return true;
      },
    },
  });
  const clear = new StrokeRouter(outlines, onClosures).follow(start, followStroke, site([], []));
  expect({ moves: run.moves, blocker: run.blocker, asks: asked.length }).toEqual({
    moves: clear.moves,
    blocker: NO_OBSTACLE,
    asks: 1,
  });
  expect(asked[0]?.[0]).toBe(0);
  expect(outlines.frames[asked[0]?.[1] ?? -1]?.move).toBe(run.moves[1]);
});

it("mirrors a clearance into the layout module within the closure's work budget", () => {
  const budgeted = new KernelClearClosure(kernel);
  const clearance = new TrackClearance();
  for (let i = 0; i < 100; i++) clearance.addRect(i * 40, 0, i * 40 + 20, 20);
  const added = vi.spyOn(budgeted.engine, "clearanceFill");
  try {
    const ready = budgeted.prepare(clearance, new TrackClearance(), 1);
    expect({
      ready,
      withinBudget: added.mock.calls.flatMap(([, outlines]) => outlines).length <= 8,
    }).toEqual({
      ready: false,
      withinBudget: true,
    });
  } finally {
    added.mockRestore();
  }
});

it("lays a piece across two models that each clear it, asking each once", () => {
  const { outlines, starts, followStroke } = fixture;
  const start = starts[0];
  if (!start) throw new Error("no start");
  const length = outlines.frameFor(outlines.kit.straight).lengthLdu;
  const clearance = clearanceOf([
    [1.2 * length, -10, 1.4 * length, 10],
    [1.5 * length, -10, 1.7 * length, 10],
  ]);
  let asks = 0;
  const base = site([], []);
  const run = new StrokeRouter(outlines, onClosures).follow(start, followStroke, {
    ...base,
    clearance,
    support: {
      ...base.support,
      clears: (id, _frame, _xStuds, _zStuds, _placedHeading, skips) => {
        asks++;
        if (asks > clearance.count) return false;
        skips.push(id);
        return true;
      },
    },
  });
  const clear = new StrokeRouter(outlines, onClosures).follow(start, followStroke, site([], []));
  expect({ moves: run.moves, blocker: run.blocker, asks }).toEqual({
    moves: clear.moves,
    blocker: NO_OBSTACLE,
    asks: 2,
  });
});

it("clears a model of two outline boxes in one ask, from the piece's placement", () => {
  const { outlines, starts, followStroke } = fixture;
  const start = starts[0];
  if (!start) throw new Error("no start");
  const length = outlines.frameFor(outlines.kit.straight).lengthLdu;
  const clearance = clearanceOf([
    [1.2 * length, -10, 1.4 * length, 10],
    [1.5 * length, -10, 1.7 * length, 10],
  ]);
  const asked: number[][] = [];
  const base = site([], []);
  const run = new StrokeRouter(outlines, onClosures).follow(start, followStroke, {
    ...base,
    clearance,
    support: {
      ...base.support,
      clears: (id, frame, xStuds, zStuds, placedHeading, skips) => {
        asked.push([id, outlines.frames.indexOf(frame), xStuds, zStuds, placedHeading]);
        if (asked.length > clearance.count) return false;
        for (let box = 0; box < clearance.count; box++) skips.push(box);
        return true;
      },
    },
  });
  const clear = new StrokeRouter(outlines, onClosures).follow(start, followStroke, site([], []));
  expect({ moves: run.moves, blocker: run.blocker, asks: asked.length }).toEqual({
    moves: clear.moves,
    blocker: NO_OBSTACLE,
    asks: 1,
  });
  expect(asked[0]?.[0]).toBe(0);
  expect(outlines.frames[asked[0]?.[1] ?? -1]?.move).toBe(run.moves[1]);
});
