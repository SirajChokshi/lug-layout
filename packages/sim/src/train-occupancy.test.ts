import {
  buildSimTrack,
  NO_SWITCH,
  placeSegments,
  segmentsEnd,
  type PlanPose,
  type SimPathSegment,
} from "@brr/domain";
import { describe, expect, it } from "vitest";
import { createSimSession } from "./create-sim-session.ts";
import type { SimSession } from "./sim-session.ts";
import { SIM_TICK_HZ, type OpenEndRule, type Simulation, type TrainSpec } from "./simulation.ts";

interface PieceRoute {
  readonly from: number;
  readonly to: number;
  readonly segments: ReadonlyArray<SimPathSegment>;
}

interface Piece {
  readonly ends: ReadonlyArray<PlanPose>;
  readonly routes: ReadonlyArray<PieceRoute>;
}

interface StandingTrain {
  readonly cars: number;
  readonly edge: number;
  readonly offsetLdu: number;
}

const ORIGIN: PlanPose = { x: 0, z: 0, heading: 0 };
const STRAIGHT_LDU = 320;
const JOIN_LDU = 0.5;
const CROSSING_HALF_LDU = 800;
const LOBE_CURVES = 12;
const EIGHTH_OF_HALF_TURN = Math.PI / 8;
const CAR = { lengthLdu: 600, frontBogieLdu: 150, rearBogieLdu: 450 };
const TOP_SPEED = 400;

function trainOf(cars: number): TrainSpec {
  return {
    vehicles: Array.from({ length: cars }, () => CAR),
    maxSpeedLduPerS: TOP_SPEED,
    accelerationLduPerS2: 150,
    brakingLduPerS2: 300,
  };
}

function straight(lengthLdu: number): SimPathSegment {
  return { kind: "straight", lengthLdu };
}

function curve(radiusLdu: number): SimPathSegment {
  return { kind: "arc", radiusLdu, sweepRadians: EIGHTH_OF_HALF_TURN };
}

function turned(pose: PlanPose): PlanPose {
  return { ...pose, heading: pose.heading + Math.PI };
}

function at<T>(list: ReadonlyArray<T>, index: number): T {
  const value = list[index];
  if (value === undefined) throw new Error(`nothing at ${index}`);
  return value;
}

function pieceFrom(start: PlanPose, legs: ReadonlyArray<SimPathSegment>): Piece {
  return {
    ends: [turned(start), ...legs.map((leg) => segmentsEnd(start, placeSegments(start, [leg])))],
    routes: legs.map((leg, index) => ({ from: 0, to: index + 1, segments: [leg] })),
  };
}

function run(start: PlanPose, segments: ReadonlyArray<SimPathSegment>): Piece[] {
  const pieces: Piece[] = [];
  let from = start;
  for (const segment of segments) {
    const piece = pieceFrom(from, [segment]);
    pieces.push(piece);
    from = at(piece.ends, 1);
  }
  return pieces;
}

function straights(start: PlanPose, count: number): Piece[] {
  return run(
    start,
    Array.from({ length: count }, () => straight(STRAIGHT_LDU)),
  );
}

function meets(a: PlanPose, b: PlanPose): boolean {
  return Math.hypot(a.x - b.x, a.z - b.z) < JOIN_LDU && Math.cos(a.heading - b.heading) < 0;
}

function session(
  pieces: ReadonlyArray<Piece>,
  standing: ReadonlyArray<StandingTrain>,
  openEnds: OpenEndRule = "brake",
): SimSession {
  const ends = pieces.flatMap((piece, placement) =>
    piece.ends.map((pose) => ({ pose, placement })),
  );
  const firstEnd = pieces.map((_, p) => ends.findIndex(({ placement }) => placement === p));
  const directed = pieces.flatMap((piece, placement) =>
    piece.routes.flatMap(({ from, to }) => {
      const first = at(firstEnd, placement);
      return [
        { placement, from: first + from, to: first + to },
        { placement, from: first + to, to: first + from },
      ];
    }),
  );
  const partner = ends.map((end, e) =>
    ends.findIndex((other, o) => o !== e && meets(end.pose, other.pose)),
  );
  const leaving = ends.map((_, e) =>
    directed.flatMap(({ from }, edge) => (from === e ? [edge] : [])),
  );
  const switchEnd = leaving.flatMap((edges, e) => (edges.length > 1 ? [e] : []));
  const nextEnd = directed.map(({ to }) => at(partner, to));
  const successors = nextEnd.map((end) => leaving[end] ?? []);
  const edgeSwitch = nextEnd.map((end) =>
    switchEnd.includes(end) ? switchEnd.indexOf(end) : NO_SWITCH,
  );
  const { track } = buildSimTrack({
    routes: pieces.flatMap((piece) =>
      piece.routes.map(({ from, to, segments }) => ({
        from: turned(at(piece.ends, from)),
        to: at(piece.ends, to),
        segments,
      })),
    ),
    successors,
    switchOfEdge: edgeSwitch,
    switchCount: switchEnd.length,
  });
  return createSimSession({
    track,
    capacity: {
      trains: standing.length,
      vehicles: standing.reduce((sum, { cars }) => sum + cars, 0),
    },
    trains: standing.map(({ cars, edge, offsetLdu }) => ({
      spec: trainOf(cars),
      placement: { edge, offsetLdu },
    })),
    openEnds,
    railway: {
      autopilotSeed: null,
      topology: {
        placementCount: pieces.length,
        edgeCount: directed.length,
        switchCount: switchEnd.length,
        edgePlacement: Int32Array.from(directed, ({ placement }) => placement),
        edgeFromEnd: Int32Array.from(directed, ({ from }) => from),
        endPlacement: Int32Array.from(ends, ({ placement }) => placement),
        endPartner: Int32Array.from(partner),
        switchEnd: Int32Array.from(switchEnd),
        successorStart: track.successorStart,
        successors: track.successors,
        edgeSwitch: Int32Array.from(edgeSwitch),
      },
    },
  });
}

function advance(sim: Simulation, seconds: number): void {
  for (let tick = 0; tick < seconds * SIM_TICK_HZ; tick++) sim.step();
}

const STEM_PIECES = 30;
const LAST_STEM_EDGE = 2 * (STEM_PIECES - 1);
const FIRST_LOBE_EDGE = 2 * STEM_PIECES + 4;

function crossingWithALobe(): Piece[] {
  const h = CROSSING_HALF_LDU;
  const across = [straight(2 * h)];
  return [
    ...straights({ x: -h - STEM_PIECES * STRAIGHT_LDU, z: 0, heading: 0 }, STEM_PIECES),
    {
      ends: [
        { x: -h, z: 0, heading: Math.PI },
        { x: h, z: 0, heading: 0 },
        { x: 0, z: h, heading: Math.PI / 2 },
        { x: 0, z: -h, heading: -Math.PI / 2 },
      ],
      routes: [
        { from: 0, to: 1, segments: across },
        { from: 2, to: 3, segments: across },
      ],
    },
    ...run(
      { x: h, z: 0, heading: 0 },
      Array.from({ length: LOBE_CURVES }, () => curve(h)),
    ),
    ...straights({ x: 0, z: -h, heading: -Math.PI / 2 }, STEM_PIECES),
  ];
}

describe("track a parked train has not reached", () => {
  it("leaves a switch just ahead of a parked train free to throw, and locks it once the train moves", () => {
    const lead = straights(ORIGIN, 4);
    const points = pieceFrom(at(at(lead, 3).ends, 1), [straight(640), curve(800)]);
    const pieces = [
      ...lead,
      points,
      ...straights(at(points.ends, 1), 3),
      ...straights(at(points.ends, 2), 3),
    ];
    const parked = session(pieces, [{ cars: 1, edge: 6, offsetLdu: STRAIGHT_LDU - 10 }]);
    advance(parked.simulation, 1);
    expect(parked.apply({ kind: "switch", switchIndex: 0, state: 1 })).toBe(true);
    parked.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 100 });
    advance(parked.simulation, 1);
    expect(parked.apply({ kind: "switch", switchIndex: 0, state: 0 })).toBe(false);
  });

  it("lets another train over a crossing that a parked train stands short of", () => {
    const standing = [
      { cars: 1, edge: LAST_STEM_EDGE, offsetLdu: STRAIGHT_LDU - 10 },
      { cars: 1, edge: FIRST_LOBE_EDGE + 2 * (LOBE_CURVES - 1), offsetLdu: 100 },
    ];
    const both = session(crossingWithALobe(), standing);
    both.apply({ kind: "drive", train: 1, signedSpeedLduPerS: TOP_SPEED });
    advance(both.simulation, 10);
    expect(both.simulation.trainEdge[1]).toBeGreaterThanOrEqual(FIRST_LOBE_EDGE + 2 * LOBE_CURVES);
  });
});

describe("a train meeting its own cars", () => {
  it("stops short of a crossing its own tail still stands on, and backs away", () => {
    const long = session(crossingWithALobe(), [
      { cars: 11, edge: LAST_STEM_EDGE, offsetLdu: STRAIGHT_LDU },
    ]);
    const sim = long.simulation;
    long.apply({ kind: "drive", train: 0, signedSpeedLduPerS: TOP_SPEED });
    advance(sim, 30);
    expect(sim.trainSpeed[0]).toBe(0);
    expect(sim.trainEdge[0]).toBe(FIRST_LOBE_EDGE + 2 * (LOBE_CURVES - 1));
    expect(sim.keeper?.heldBy[0]).toBe(0);
    long.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -TOP_SPEED });
    advance(sim, 2);
    expect(sim.trainSpeed[0]).toBeGreaterThan(0);
  });
});

describe("a piece with points at every end", () => {
  const LENGTH = 640;
  const SPACING = 320;
  const LEFT_POINTS = 0;
  const FAR_RIGHT_POINTS = 3;
  const CROSSING_OVER = 1;

  function doubleCrossover(x: number): Piece {
    const radiusLdu = (LENGTH ** 2 + SPACING ** 2) / (4 * SPACING);
    const lean = 2 * Math.atan2(SPACING, LENGTH);
    const leaning = (sweepRadians: number): SimPathSegment[] => [
      { kind: "arc", radiusLdu, sweepRadians },
      { kind: "arc", radiusLdu, sweepRadians: -sweepRadians },
    ];
    return {
      ends: [0, SPACING].flatMap((z) => [
        { x, z, heading: Math.PI },
        { x: x + LENGTH, z, heading: 0 },
      ]),
      routes: [
        { from: 0, to: 1, segments: [straight(LENGTH)] },
        { from: 2, to: 3, segments: [straight(LENGTH)] },
        { from: 0, to: 3, segments: leaning(lean) },
        { from: 2, to: 1, segments: leaning(-lean) },
      ],
    };
  }

  it("sets the points it leaves by as well as the points it enters by, so the train backs out the way it came", () => {
    const track = [
      ...straights(ORIGIN, 6),
      doubleCrossover(6 * STRAIGHT_LDU),
      ...straights({ x: 6 * STRAIGHT_LDU + LENGTH, z: 0, heading: 0 }, 4),
      ...straights({ x: 6 * STRAIGHT_LDU + LENGTH, z: SPACING, heading: 0 }, 4),
    ];
    const over = session(track, [{ cars: 1, edge: 10, offsetLdu: 100 }]);
    const sim = over.simulation;
    expect(over.apply({ kind: "switch", switchIndex: LEFT_POINTS, state: CROSSING_OVER })).toBe(
      true,
    );
    over.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 200 });
    while ((sim.trainEdge[0] ?? 0) !== 2 * 14 + 6) sim.step();
    expect([sim.switchStates[LEFT_POINTS], sim.switchStates[FAR_RIGHT_POINTS]]).toEqual([
      CROSSING_OVER,
      CROSSING_OVER,
    ]);
    over.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -200 });
    advance(sim, 12);
    expect(sim.trainEdge[0]).toBeLessThan(2 * 6);
  });
});

describe("a train over an open end", () => {
  it("backs away along the track when it stopped with its front overhanging", () => {
    const end = session(straights(ORIGIN, 6), [{ cars: 1, edge: 10, offsetLdu: 100 }], "derail");
    const sim = end.simulation;
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 100 });
    while (sim.overrunLdu(0) === 0) sim.step();
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 0 });
    advance(sim, 1);
    expect(sim.overrunLdu(0)).toBeGreaterThan(0);
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -100 });
    advance(sim, 2);
    expect(sim.facing(0)).toBe(-1);
    expect(sim.trainSpeed[0]).toBe(100);
  });

  it("turns twice where it overhangs without moving", () => {
    const end = session(straights(ORIGIN, 6), [{ cars: 1, edge: 10, offsetLdu: 100 }], "derail");
    const sim = end.simulation;
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 100 });
    while (sim.overrunLdu(0) === 0) sim.step();
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 0 });
    advance(sim, 1);
    const overhang = sim.overrunLdu(0);
    expect(end.apply({ kind: "reverse", train: 0 })).toBe(true);
    expect(end.apply({ kind: "reverse", train: 0 })).toBe(true);
    expect(sim.overrunLdu(0)).toBeCloseTo(overhang, 6);
  });

  it("goes back on the rails only once no other train stands there", () => {
    const end = session(
      straights(ORIGIN, 12),
      [
        { cars: 1, edge: 22, offsetLdu: 0 },
        { cars: 1, edge: 14, offsetLdu: 0 },
      ],
      "derail",
    );
    const sim = end.simulation;
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: TOP_SPEED });
    end.apply({ kind: "drive", train: 1, signedSpeedLduPerS: TOP_SPEED });
    advance(sim, 20);
    expect(sim.derailed(0)).toBe(true);
    expect(end.apply({ kind: "rerail", train: 0 })).toBe(false);
    end.apply({ kind: "drive", train: 1, signedSpeedLduPerS: -TOP_SPEED });
    advance(sim, 3);
    expect(end.apply({ kind: "rerail", train: 0 })).toBe(true);
    expect(sim.overrunLdu(0)).toBe(0);
  });
});

describe("train length", () => {
  it("carries a train over as many pieces as it covers, however short, and back again", () => {
    const pieces = run(
      ORIGIN,
      Array.from({ length: 200 }, () => straight(40)),
    );
    const long = session(pieces, [{ cars: 10, edge: 2 * 160, offsetLdu: 20 }]);
    const sim = long.simulation;
    const start = new Float64Array(10 * 4);
    const moved = new Float64Array(10 * 4);
    sim.writeVehiclePoses(start);
    long.apply({ kind: "drive", train: 0, signedSpeedLduPerS: TOP_SPEED });
    advance(sim, 2);
    long.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -TOP_SPEED });
    advance(sim, 3);
    sim.writeVehiclePoses(moved);
    const shift = (moved[0] ?? 0) - (start[0] ?? 0);
    for (let i = 0; i < moved.length; i += 2) {
      expect((moved[i] ?? 0) - (start[i] ?? 0)).toBeCloseTo(shift, 6);
    }
    expect(sim.facing(0)).toBe(-1);
  });
});
