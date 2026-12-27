import {
  HALF_TURN_16,
  POSE16_IDENTITY,
  QUARTER_TURN_16,
  composePose16,
  isLatticePose16,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  zeta16,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import { TrackCatalog, type TrackPiece } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { expect, it } from "vitest";
import catalogJson from "../../../../docs/verified-facts/track-catalog.json" with { type: "json" };
import { CLOSURE_BUDGET } from "./closure.ts";
import { drawingKit } from "./drawing-kit.ts";
import { arranged, arrangementSpan, type TrackArrangement } from "./track-arrangement.ts";
import {
  crossingOf,
  crossoverBlueprint,
  doubleOvalBlueprint,
  ovalBlueprint,
  passingSidingBlueprint,
  reversingLoopBlueprint,
  turnoutOf,
  type Turnout,
} from "./track-blueprints.ts";
import type { DrawingKit } from "./drawing-kit.ts";
import { TrackGraph } from "./track-graph.ts";
import { trackInsertions, type TrackInsertion } from "./track-insertion.ts";
import { TrackLayout, type TrackPieceSpec, type TrackRoute } from "./track-layout.ts";
import { connectorPose, layMoves, trackMove, type TrackPieceDef } from "./track-pose.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";

const kernel = freshLayoutKernel();

function insertionsOf(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  arrangement: TrackArrangement,
): ReadonlyArray<TrackInsertion> {
  return trackInsertions(kernel, graph, layout, liftable, through, [arrangement])[0] ?? [];
}

const NINE_VOLT_SYSTEMS: ReadonlySet<string> = new Set(["ldraw:74746", "ldraw:32087"]);

const catalog = decodedOrThrow(decode(TrackCatalog, catalogJson), "track-catalog.json");
const pieces = catalog.pieces.filter(
  (piece) => NINE_VOLT_SYSTEMS.has(piece.system) && piece.status === "certified",
);
const defs: ReadonlyArray<TrackPieceDef> = pieces.map((piece) => ({
  id: piece.id,
  connectors: piece.connectors.map((connector) => connector.pose),
}));
const specs = pieces.map((piece, index) => ({
  connectors: defs[index]?.connectors ?? [],
  routes: piece.routes.map(({ from, to }) => ({ from, to })),
}));
const built = drawingKit(defs);
if (built.kind !== "kit") throw new Error(built.reason);
const kit = built.kit;
const ENTRY = 0;
const EXIT = 1;
const RUN = 24;
const SIZES = 4;

function indexOf(piece: TrackPieceDef): number {
  return defs.findIndex((def) => def.id === piece.id);
}

function turnout(id: string): Turnout {
  const index = pieces.findIndex((piece) => piece.id === id);
  const found = defs[index] && turnoutOf(defs[index], specs[index]?.routes ?? []);
  if (!found) throw new Error(`${id} is not a turnout`);
  return found;
}

function indexOfKind(kind: TrackPiece["kind"]): number {
  const index = pieces.findIndex((piece) => piece.kind === kind);
  if (index < 0) throw new Error(`the certified 9V catalog has no ${kind}`);
  return index;
}

const RIGHT = turnout("ldraw:75541-f1");
const LEFT = turnout("ldraw:75542-f1");
const STRAIGHT = indexOfKind("straight");

function straightRun(count: number): TrackLayout {
  const layout = new TrackLayout(specs);
  let last = layout.place(STRAIGHT, POSE16_IDENTITY, 0);
  for (let i = 1; i < count; i++) {
    last = layout.attach(STRAIGHT, ENTRY, { placement: last, connector: EXIT });
  }
  return layout;
}

function laid(arrangement: TrackArrangement, frame: Pose16, layout = new TrackLayout(specs)) {
  for (const { piece, placement } of arrangement.pieces) {
    layout.place(piece, composePose16(frame, placement), 0);
  }
  return TrackGraph.of(layout, kernel);
}

function insertedInRun(arrangement: TrackArrangement) {
  const run = straightRun(RUN);
  const graph = TrackGraph.of(run, kernel);
  const [insertion] = insertionsOf(graph, run, run.count, RUN / 2, arrangement);
  if (!insertion) return null;
  const after = new TrackLayout(specs);
  for (let p = 0; p < run.count; p++) {
    if (!insertion.replaces.has(p)) after.place(run.piece(p), run.pose(p), 0);
  }
  return {
    replaced: insertion.replaces.size,
    graph: laid(arrangement, insertion.placement, after),
  };
}

function sideOf(arrangement: TrackArrangement): number {
  return Math.sign(
    arrangement.pieces.reduce((sum, { placement }) => sum + zeta16ToStuds(placement.position).z, 0),
  );
}

it("reads a switch's points, straight and branch from its routes, and finds no turnout in a straight, curve or crossing", () => {
  expect(RIGHT).toMatchObject({ points: 0, straight: 1, branch: 2 });
  for (const kind of ["straight", "curve", "crossing"] as const) {
    const index = indexOfKind(kind);
    const def = defs[index];
    if (!def) throw new Error(`no ${kind}`);
    expect(turnoutOf(def, specs[index]?.routes ?? [])).toBeNull();
  }
});

it("closes an oval of the kit's straights and curves on itself at every size, every end joined", () => {
  for (let size = 0; size < SIZES; size++) {
    const oval = arranged(ovalBlueprint(kit, size), indexOf);
    const graph = laid(oval, POSE16_IDENTITY);

    expect(oval.ends).toEqual([]);
    expect(graph.openEnds.length).toBe(0);
    expect(graph.issues).toEqual([]);
    expect(oval.pieces.filter((p) => p.piece === STRAIGHT)).toHaveLength(2 * size);
  }
});

it("drops a passing siding of either hand into a straight run in place of the stretch between its points, joining both switches and leaving only the run's own ends open, longer at each size", () => {
  for (const [hand, mirror] of [
    [RIGHT, LEFT],
    [LEFT, RIGHT],
  ] as const) {
    let previous = 0;
    for (let size = 0; size < SIZES; size++) {
      const siding = arranged(
        passingSidingBlueprint(kit, hand, mirror, size, CLOSURE_BUDGET),
        indexOf,
      );
      const dropped = insertedInRun(siding);

      expect(siding.ends).toHaveLength(2);
      expect(dropped?.graph.issues).toEqual([]);
      expect(dropped?.graph.openEnds.length).toBe(2);
      expect(dropped?.replaced).toBeGreaterThan(previous);
      previous = dropped?.replaced ?? Infinity;
    }
  }
  const right = arranged(passingSidingBlueprint(kit, RIGHT, LEFT, 0, CLOSURE_BUDGET), indexOf);
  const left = arranged(passingSidingBlueprint(kit, LEFT, RIGHT, 0, CLOSURE_BUDGET), indexOf);
  expect(sideOf(right)).toBe(-sideOf(left));
});

const RAISED_PLATES = 30;

function doubleTrack(apartStuds: bigint, besidePlates = 0): TrackLayout {
  const layout = straightRun(RUN);
  const besideStart = pose16(zeta16([0n, 0n, 0n, 0n, apartStuds, 0n, 0n, 0n]), 0);
  let last = layout.place(STRAIGHT, besideStart, besidePlates);
  for (let i = 1; i < RUN; i++) {
    last = layout.attach(STRAIGHT, ENTRY, { placement: last, connector: EXIT });
  }
  return layout;
}

function reachesBesideLine(insertion: TrackInsertion): boolean {
  return [...insertion.replaces].some((placement) => placement >= RUN);
}

function linesApart(arrangement: TrackArrangement): bigint {
  const across = arrangement.ends.map((end) => end.position[4]);
  return across.reduce((far, z) => (z * z > far * far ? z : far), 0n);
}

it("builds a crossover from either hand's switch whose second switch sits on a parallel line on the stud lattice, and drops it into a double track that far apart in place of a stretch of each line, joining all four ends; closer tracks take none", () => {
  for (const hand of [RIGHT, LEFT]) {
    const crossover = arranged(crossoverBlueprint(kit, hand), indexOf);
    const apart = linesApart(crossover);
    const offsets = crossover.ends.map((end) => end.position.filter((_, power) => power % 4 !== 0));

    expect(crossover.ends).toHaveLength(4);
    expect(apart).not.toBe(0n);
    expect(offsets.flat().every((coefficient) => coefficient === 0n)).toBe(true);

    const layout = doubleTrack(apart);
    const insertion = insertionsOf(
      TrackGraph.of(layout, kernel),
      layout,
      layout.count,
      RUN / 2,
      crossover,
    ).find(reachesBesideLine);
    if (!insertion) throw new Error("the crossover found no place across the double track");
    const after = new TrackLayout(specs);
    for (let p = 0; p < layout.count; p++) {
      if (!insertion.replaces.has(p)) after.place(layout.piece(p), layout.pose(p), 0);
    }
    const graph = laid(crossover, insertion.placement, after);
    const replaced = [...insertion.replaces];

    expect(replaced.some((p) => p < RUN)).toBe(true);
    expect(replaced.some((p) => p >= RUN)).toBe(true);
    expect(insertion.joins).toBe(4);
    expect(graph.issues).toEqual([]);
    expect(graph.openEnds.length).toBe(4);

    const closer = doubleTrack(apart - kit.straightStuds * BigInt(Math.sign(Number(apart))));
    expect(
      insertionsOf(TrackGraph.of(closer, kernel), closer, closer.count, RUN / 2, crossover).filter(
        reachesBesideLine,
      ),
    ).toEqual([]);
  }
});

it("spans a passing siding of each size along its one line exactly as far as the straights it replaces in a run, and a crossover along two lines, its first as far as the straights it replaces there", () => {
  for (let size = 0; size < SIZES; size++) {
    const siding = arranged(
      passingSidingBlueprint(kit, RIGHT, LEFT, size, CLOSURE_BUDGET),
      indexOf,
    );
    const span = arrangementSpan(siding);
    const replaced = insertedInRun(siding)?.replaced ?? 0;

    expect(span).toEqual({
      firstLine: replaced * Number(kit.straightStuds),
      whole: replaced * Number(kit.straightStuds),
      lines: 1,
    });
  }
  const crossover = arranged(crossoverBlueprint(kit, RIGHT), indexOf);
  const span = arrangementSpan(crossover);
  const replacedOnOneLine = insertedInRun(crossover)?.replaced ?? 0;

  expect(span?.lines).toBe(2);
  expect(span?.firstLine).toBe(replacedOnOneLine * Number(kit.straightStuds));
  expect(span?.whole).toBeGreaterThan(span?.firstLine ?? Infinity);
});

it("closes a reversing loop from a switch's straight exit back into its branch, leaving one open end at its points", () => {
  for (const hand of [RIGHT, LEFT]) {
    const loop = arranged(reversingLoopBlueprint(kit, hand, CLOSURE_BUDGET), indexOf);
    const graph = laid(loop, POSE16_IDENTITY);

    expect(loop.ends).toHaveLength(1);
    expect(graph.openEnds.length).toBe(1);
    expect(graph.issues).toEqual([]);
  }
});

interface KitUnderTest {
  readonly kit: DrawingKit;
  readonly specs: ReadonlyArray<TrackPieceSpec>;
  readonly indexOf: (piece: TrackPieceDef) => number;
  readonly straight: number;
}

const NINE_VOLT: KitUnderTest = { kit, specs, indexOf, straight: STRAIGHT };
const CROSSOVER_ROOM = 8;

function fusedStraights(count: number): TrackPieceDef {
  const { placed } = layMoves(
    POSE16_IDENTITY,
    Array.from({ length: count }, () => kit.straight),
  );
  const first = placed[0];
  const last = placed.at(-1);
  if (!first || !last) throw new Error(`no run of ${count} straights`);
  return {
    id: `${count} fused 9V straights`,
    connectors: [connectorPose(first, kit.straight.from), connectorPose(last, kit.straight.to)],
  };
}

function kitWithStraight(straight: TrackPieceDef): KitUnderTest {
  const rebuilt = drawingKit([straight, ...defs.filter((_, index) => index !== STRAIGHT)]);
  if (rebuilt.kind !== "kit") throw new Error(rebuilt.reason);
  const added = specs.length;
  return {
    kit: rebuilt.kit,
    specs: [...specs, { connectors: straight.connectors, routes: specs[STRAIGHT]?.routes ?? [] }],
    indexOf: (piece) => (piece.id === straight.id ? added : indexOf(piece)),
    straight: added,
  };
}

function crossoverSpacing({ kit: drawing, indexOf: index }: KitUnderTest): bigint {
  const apart = linesApart(arranged(crossoverBlueprint(drawing, RIGHT), index));
  return apart < 0n ? -apart : apart;
}

function sidesFacing(layout: TrackLayout, drawing: DrawingKit, heading: number) {
  const joints: Pose16[] = [];
  for (let placement = 0; placement < layout.count; placement++) {
    joints.push(layout.connectorPose(placement, ENTRY), layout.connectorPose(placement, EXIT));
  }
  const along = joints
    .filter((joint) => normalizeHeading16(joint.heading - heading) % HALF_TURN_16 === 0)
    .map((joint) => pose16(rotateZeta16(joint.position, -heading), joint.heading - heading));
  const lines = [...new Set(along.map((joint) => joint.position[4]))].toSorted((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const length = drawing.straightStuds;
  return {
    lattice: along.every(isLatticePose16),
    lines: lines.length,
    nearGap: (lines[1] ?? 0n) - (lines[0] ?? 0n),
    farGap: (lines[3] ?? 0n) - (lines[2] ?? 0n),
    phases: new Set(along.map((joint) => ((joint.position[0] % length) + length) % length)).size,
  };
}

it("closes a double oval of the 9V kit, and of a kit whose straight is two 9V straights fused, at every size: every end joined, its outer loop exactly the crossover's spacing outside the inner one along both long sides and beyond both ends, on the stud lattice, with every joint along them in step", () => {
  for (const tested of [NINE_VOLT, kitWithStraight(fusedStraights(2))]) {
    const apart = crossoverSpacing(tested);
    const offset = Number(apart / tested.kit.straightStuds);
    for (let size = 0; size < SIZES; size++) {
      const doubleOval = arranged(
        doubleOvalBlueprint(tested.kit, RIGHT, LEFT, size),
        tested.indexOf,
      );
      const layout = new TrackLayout(tested.specs);
      const graph = laid(doubleOval, POSE16_IDENTITY, layout);

      expect(doubleOval.ends).toEqual([]);
      expect(graph.openEnds.length).toBe(0);
      expect(graph.issues).toEqual([]);
      expect(doubleOval.pieces.filter((p) => p.piece === tested.straight)).toHaveLength(
        4 * size + 8 * offset,
      );
      for (const heading of [0, QUARTER_TURN_16]) {
        expect(sidesFacing(layout, tested.kit, heading)).toEqual({
          lattice: true,
          lines: 4,
          nearGap: apart,
          farGap: apart,
          phases: 1,
        });
      }
    }
  }
});

function shiftedFrom(arrangement: TrackArrangement, first: number, shift: Pose16): TrackLayout {
  const layout = new TrackLayout(specs);
  arrangement.pieces.forEach(({ piece, placement }, index) => {
    layout.place(piece, index < first ? placement : composePose16(shift, placement), 0);
  });
  return layout;
}

function crossoversBetweenLoops(layout: TrackLayout, innerPieces: number) {
  const graph = TrackGraph.of(layout, kernel);
  return [RIGHT, LEFT].map((hand) => {
    const crossover = arranged(crossoverBlueprint(kit, hand), indexOf);
    for (let through = 0; through < innerPieces; through++) {
      const insertion = insertionsOf(graph, layout, layout.count, through, crossover).find(
        (found) => [...found.replaces].some((placement) => placement >= innerPieces),
      );
      if (!insertion) continue;
      const after = new TrackLayout(specs);
      for (let p = 0; p < layout.count; p++) {
        if (!insertion.replaces.has(p)) after.place(layout.piece(p), layout.pose(p), 0);
      }
      const dropped = laid(crossover, insertion.placement, after);
      return { joins: insertion.joins, openEnds: dropped.openEnds.length, issues: dropped.issues };
    }
    return null;
  });
}

it("drops a crossover of either hand between the double oval's two loops in place of a stretch of each, joining all four ends, and none once its outer loop is half a straight out of step", () => {
  const doubleOval = arranged(doubleOvalBlueprint(kit, RIGHT, LEFT, CROSSOVER_ROOM), indexOf);
  const innerPieces = ovalBlueprint(kit, CROSSOVER_ROOM).length;
  const halfStraight = pose16(zeta16([kit.straightStuds / 2n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
  const dropped = { joins: 4, openEnds: 0, issues: [] };

  expect(
    crossoversBetweenLoops(shiftedFrom(doubleOval, innerPieces, POSE16_IDENTITY), innerPieces),
  ).toEqual([dropped, dropped]);
  expect(
    crossoversBetweenLoops(shiftedFrom(doubleOval, innerPieces, halfStraight), innerPieces),
  ).toEqual([null, null]);
});

it("builds no double oval from a kit whose straight doesn't divide the crossover's spacing, though that kit still builds the crossover", () => {
  const tripled = kitWithStraight(fusedStraights(3));

  expect(crossoverSpacing(tripled) % tripled.kit.straightStuds).not.toBe(0n);
  expect(crossoverBlueprint(tripled.kit, RIGHT)).not.toEqual([]);
  for (let size = 0; size < SIZES; size++) {
    expect(doubleOvalBlueprint(tripled.kit, RIGHT, LEFT, size)).toEqual([]);
  }
});

const LONGEST_SCISSORS_DIAGONAL = 16;

function crossingSteps(piece: TrackPieceDef, routes: ReadonlyArray<TrackRoute>): number | null {
  const crossing = crossingOf(piece, routes);
  if (!crossing) return null;
  const [[a], [c]] = crossing.routes;
  const across =
    normalizeHeading16((piece.connectors[c]?.heading ?? 0) - (piece.connectors[a]?.heading ?? 0)) %
    HALF_TURN_16;
  return Math.min(across, HALF_TURN_16 - across);
}

it("finds no 9V scissors crossover on a lattice double track: the switches' 22.5° diagonals need a 45° crossing, none is pinned, and the 45° diagonals 32087 crosses at 90° put the lines a non-whole number of studs apart however long", () => {
  const crossings = pieces.flatMap((piece, index) => {
    const def = defs[index];
    const steps = def ? crossingSteps(def, specs[index]?.routes ?? []) : null;
    return def && steps !== null ? [{ def, steps, routes: specs[index]?.routes ?? [] }] : [];
  });
  const [ninety] = crossings;
  const branchSteps = normalizeHeading16(
    (RIGHT.piece.connectors[RIGHT.branch]?.heading ?? 0) -
      (RIGHT.piece.connectors[RIGHT.straight]?.heading ?? 0),
  );
  const route = ninety ? crossingOf(ninety.def, ninety.routes)?.routes[0] : undefined;
  if (!ninety || !route) throw new Error("the certified 9V catalog has no crossing");
  const lines = Array.from({ length: LONGEST_SCISSORS_DIAGONAL + 1 }, (_v, straights) => {
    const diagonal = Array.from({ length: straights }, () => kit.straight);
    const { end } = layMoves(POSE16_IDENTITY, [
      trackMove(RIGHT.piece, RIGHT.points, RIGHT.branch),
      kit.left,
      ...diagonal,
      trackMove(ninety.def, route[0], route[1]),
      ...diagonal,
      kit.right,
      trackMove(RIGHT.piece, RIGHT.branch, RIGHT.points),
    ]);
    return { parallel: end.heading === POSE16_IDENTITY.heading, onLattice: isLatticePose16(end) };
  });

  expect(crossings.map(({ steps }) => steps)).toEqual([QUARTER_TURN_16]);
  expect(branchSteps).toBe(1);
  expect(kit.left.turn).toBe(branchSteps);
  expect(new Set(lines.map((line) => JSON.stringify(line)))).toEqual(
    new Set([JSON.stringify({ parallel: true, onLattice: false })]),
  );
});

it("drops a crossover over the line it's held on and leaves a parallel line at another height alone", () => {
  const crossover = arranged(crossoverBlueprint(kit, RIGHT), indexOf);
  const layout = doubleTrack(linesApart(crossover), RAISED_PLATES);
  const graph = TrackGraph.of(layout, kernel);
  const found = insertionsOf(graph, layout, layout.count, RUN / 2, crossover);

  expect(found.length).toBeGreaterThan(0);
  expect(found.filter(reachesBesideLine)).toEqual([]);
  expect(new Set(found.map((insertion) => insertion.joins))).toEqual(new Set([2]));
});
