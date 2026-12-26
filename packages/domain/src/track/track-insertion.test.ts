import { POSE16_IDENTITY, ZETA16_ORDER, attachPose16 } from "@brr/math";
import { TrackCatalog, type TrackPiece } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { expect, it } from "vitest";
import catalogJson from "../../../../docs/verified-facts/track-catalog.json" with { type: "json" };
import { NO_END, TrackGraph } from "./track-graph.ts";
import { pieceArrangement, type TrackArrangement } from "./track-arrangement.ts";
import { straightThrough, trackInsertions, type TrackInsertion } from "./track-insertion.ts";
import { TrackLayout } from "./track-layout.ts";
import { trackMove } from "./track-pose.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";

const kernel = freshLayoutKernel();

const NINE_VOLT_SYSTEMS: ReadonlySet<string> = new Set(["ldraw:74746", "ldraw:32087"]);

const catalog = decodedOrThrow(decode(TrackCatalog, catalogJson), "track-catalog.json");
const pieces = catalog.pieces.filter(
  (piece) => NINE_VOLT_SYSTEMS.has(piece.system) && piece.status === "certified",
);
const specs = pieces.map((piece) => ({
  connectors: piece.connectors.map((connector) => connector.pose),
  routes: piece.routes.map(({ from, to }) => ({ from, to })),
}));

function indexOfKind(kind: TrackPiece["kind"]): number {
  const index = pieces.findIndex((piece) => piece.kind === kind);
  if (index < 0) throw new Error(`the certified 9V catalog has no ${kind}`);
  return index;
}

const STRAIGHT = indexOfKind("straight");
const CURVE = indexOfKind("curve");
const SWITCH = indexOfKind("switch");
const CROSSING = indexOfKind("crossing");
const ENTRY = 0;
const EXIT = 1;
const RUN = 7;
const RAMP_RISE = 2;
const LAID_BEFORE_THE_MODEL = 3;

function run(count: number, piece = STRAIGHT): TrackLayout {
  const layout = new TrackLayout(specs);
  let last = layout.place(piece, POSE16_IDENTITY, 0);
  for (let i = 1; i < count; i++) {
    last = layout.attach(piece, ENTRY, { placement: last, connector: EXIT });
  }
  return layout;
}

function single(piece: number) {
  return pieceArrangement(piece, specs[piece]?.connectors ?? []);
}

function inserted(layout: TrackLayout, piece: number, insertion: TrackInsertion): TrackGraph {
  const after = new TrackLayout(specs);
  for (let p = 0; p < layout.count; p++) {
    if (insertion.replaces.has(p)) continue;
    after.place(layout.piece(p), layout.pose(p), layout.yPlates(p), layout.rise(p));
  }
  after.place(piece, insertion.placement, insertion.yPlates);
  return TrackGraph.of(after, kernel);
}

function insertionsOf(
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  arrangement: TrackArrangement,
): ReadonlyArray<TrackInsertion> {
  return trackInsertions(kernel, graph, layout, liftable, through, [arrangement])[0] ?? [];
}

function joinsOfLast(graph: TrackGraph): number {
  const last = graph.placementCount - 1;
  let joins = 0;
  for (let end = graph.endStart[last] ?? 0; end < (graph.endStart[last + 1] ?? 0); end++) {
    if ((graph.endPartner[end] ?? NO_END) !== NO_END) joins++;
  }
  return joins;
}

it("drops a 9V switch into a run of straights, either way along it, in place of the two straights its route covers, keeping both outer joins", () => {
  const straights = run(RUN);
  const before = TrackGraph.of(straights, kernel);

  for (let through = 0; through < RUN; through++) {
    const found = insertionsOf(before, straights, straights.count, through, single(SWITCH));
    const headings = new Set(found.map((insertion) => insertion.placement.heading));

    expect(headings.size).toBe(2);
    for (const insertion of found) {
      const after = inserted(straights, SWITCH, insertion);
      expect(insertion.replaces.size).toBe(2);
      expect(insertion.replaces.has(through)).toBe(true);
      expect(after.issues).toEqual([]);
      expect(joinsOfLast(after)).toBe(insertion.joins);
      expect(after.joinCount).toBe(before.joinCount - 1);
      expect(after.openEnds.length).toBe(before.openEnds.length + 1);
    }
  }
});

it("drops a crossing in place of one straight, joining both neighbours, and offers nothing for a straight held over a straight", () => {
  const straights = run(RUN);
  const before = TrackGraph.of(straights, kernel);
  const middle = (RUN - 1) / 2;

  const crossings = insertionsOf(before, straights, straights.count, middle, single(CROSSING));

  expect(crossings.length).toBeGreaterThan(0);
  for (const insertion of crossings) {
    const after = inserted(straights, CROSSING, insertion);
    expect([...insertion.replaces]).toEqual([middle]);
    expect(after.issues).toEqual([]);
    expect(joinsOfLast(after)).toBe(2);
    expect(after.joinCount).toBe(before.joinCount);
  }
  expect(insertionsOf(before, straights, straights.count, middle, single(STRAIGHT))).toEqual([]);
});

it("lifts nothing across a circle of curves, a model's own track, or a ramp in the run", () => {
  const curveTurn = trackMove(
    { id: pieces[CURVE]?.id ?? "", connectors: specs[CURVE]?.connectors ?? [] },
    ENTRY,
    EXIT,
  ).turn;
  const circle = run(ZETA16_ORDER / curveTurn, CURVE);
  const straights = run(RUN);
  const graph = TrackGraph.of(straights, kernel);
  const ramped = run(LAID_BEFORE_THE_MODEL);
  const entry = specs[STRAIGHT]?.connectors[ENTRY];
  if (!entry) throw new Error("the straight has no entry connector");
  const ramp = ramped.place(
    STRAIGHT,
    attachPose16(entry, ramped.connectorPose(LAID_BEFORE_THE_MODEL - 1, EXIT)),
    0,
    RAMP_RISE,
  );
  ramped.attach(STRAIGHT, ENTRY, { placement: ramp, connector: EXIT });

  expect(
    insertionsOf(TrackGraph.of(circle, kernel), circle, circle.count, 0, single(SWITCH)),
  ).toEqual([]);
  expect(insertionsOf(graph, straights, LAID_BEFORE_THE_MODEL, RUN - 1, single(SWITCH))).toEqual(
    [],
  );
  for (const insertion of insertionsOf(
    graph,
    straights,
    LAID_BEFORE_THE_MODEL,
    1,
    single(SWITCH),
  )) {
    expect([...insertion.replaces].every((p) => p < LAID_BEFORE_THE_MODEL)).toBe(true);
  }
  for (const insertion of insertionsOf(
    TrackGraph.of(ramped, kernel),
    ramped,
    ramped.count,
    LAID_BEFORE_THE_MODEL - 1,
    single(SWITCH),
  )) {
    expect(insertion.replaces.has(ramp)).toBe(false);
  }
});

const HALF_TURN_CURVES = 8;
const LOOP_SIDE_STRAIGHTS = 5;
const STRAIGHT_STUDS = 16;
const BEFORE_THE_SWITCH = 3;

function laidOn(layout: TrackLayout, last: number, piece: number, count: number): number {
  let at = last;
  for (let i = 0; i < count; i++) {
    at = layout.attach(piece, ENTRY, { placement: at, connector: EXIT });
  }
  return at;
}

it("measures the straight stretch through a piece of hand-laid track: a closed loop's side between its curves, a run as far as a switch, and none through a curve", () => {
  const loop = new TrackLayout(specs);
  let last = loop.place(STRAIGHT, POSE16_IDENTITY, 0);
  last = laidOn(loop, last, STRAIGHT, LOOP_SIDE_STRAIGHTS - 1);
  last = laidOn(loop, last, CURVE, HALF_TURN_CURVES);
  last = laidOn(loop, last, STRAIGHT, LOOP_SIDE_STRAIGHTS);
  laidOn(loop, last, CURVE, HALF_TURN_CURVES);
  const loopGraph = TrackGraph.of(loop, kernel);
  const measured = Array.from({ length: loop.count }, (_, p) => {
    const straight = straightThrough(kernel, loopGraph, loop, loop.count, p);
    return straight?.kind === "level" ? straight.studs : straight;
  });
  const branched = new TrackLayout(specs);
  const first = branched.place(STRAIGHT, POSE16_IDENTITY, 0);
  const points = branched.attach(SWITCH, 0, {
    placement: laidOn(branched, first, STRAIGHT, BEFORE_THE_SWITCH - 1),
    connector: EXIT,
  });
  laidOn(branched, points, STRAIGHT, 2);
  const branchedGraph = TrackGraph.of(branched, kernel);

  expect(loopGraph.openEnds.length).toBe(0);
  expect(measured.filter((studs) => studs === LOOP_SIDE_STRAIGHTS * STRAIGHT_STUDS)).toHaveLength(
    2 * LOOP_SIDE_STRAIGHTS,
  );
  expect(measured.filter((studs) => studs === null)).toHaveLength(2 * HALF_TURN_CURVES);
  expect(straightThrough(kernel, branchedGraph, branched, branched.count, first)).toEqual({
    kind: "level",
    studs: BEFORE_THE_SWITCH * STRAIGHT_STUDS,
  });
  expect(straightThrough(kernel, branchedGraph, branched, branched.count, points)).toBeNull();
});
