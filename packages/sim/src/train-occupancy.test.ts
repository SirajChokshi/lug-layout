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
  readonly coupled?: boolean;
  readonly bareFront?: boolean;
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
    trains: standing.map(({ cars, edge, offsetLdu, coupled, bareFront }) => ({
      spec: coupled
        ? {
            ...trainOf(cars),
            vehicles: Array.from({ length: cars }, (_, v) => ({
              lengthLdu: 600,
              frontBogieLdu: 150,
              rearBogieLdu: 450,
              geometry: {
                front: {
                  pivotXLdu: -150,
                  pivotZLdu: 0,
                  leadAxleXLdu: -150,
                  trailAxleXLdu: -150,
                  axleZLdu: 0,
                  pivots: false,
                },
                rear: {
                  pivotXLdu: -450,
                  pivotZLdu: 0,
                  leadAxleXLdu: -450,
                  trailAxleXLdu: -450,
                  axleZLdu: 0,
                  pivots: false,
                },
                frontCoupler: { xLdu: 0, zLdu: 0, mount: "body" as const },
                rearCoupler: { xLdu: -600, zLdu: 0, mount: "body" as const },
              },
              ends: [
                bareFront && v === 0 ? ("none" as const) : ("coupler" as const),
                "coupler" as const,
              ] as const,
            })),
          }
        : trainOf(cars),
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

const LEAD_PIECES = 4;
const LEG_PIECES = 8;
const THROUGH_EDGE = 2 * LEAD_PIECES;
const FIRST_STRAIGHT_LEG_EDGE = THROUGH_EDGE + 4;
const FIRST_BRANCH_EDGE = FIRST_STRAIGHT_LEG_EDGE + 2 * LEG_PIECES;

function branchingLine(): Piece[] {
  const lead = straights(ORIGIN, LEAD_PIECES);
  const points = pieceFrom(at(at(lead, LEAD_PIECES - 1).ends, 1), [straight(640), curve(800)]);
  return [
    ...lead,
    points,
    ...straights(at(points.ends, 1), LEG_PIECES),
    ...straights(at(points.ends, 2), LEG_PIECES),
  ];
}

function alongStraights(sim: Simulation, train: number): number {
  return ((sim.trainEdge[train] ?? 0) / 2) * STRAIGHT_LDU + (sim.trainOffset[train] ?? 0);
}

describe("track a parked train has not reached", () => {
  it("leaves a switch just ahead of a parked train free to throw, and locks it once the train moves", () => {
    const parked = session(branchingLine(), [
      { cars: 1, edge: 2 * (LEAD_PIECES - 1), offsetLdu: STRAIGHT_LDU - 10 },
    ]);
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

describe("the track under a train", () => {
  const ON_THE_BRANCH = { cars: 2, edge: FIRST_BRANCH_EDGE + 2, offsetLdu: 300 };

  it("lets a train back off a branch whose switch is set straight, past a train on the straight leg", () => {
    const both = session(branchingLine(), [
      ON_THE_BRANCH,
      { cars: 1, edge: FIRST_STRAIGHT_LEG_EDGE + 2, offsetLdu: STRAIGHT_LDU },
    ]);
    const sim = both.simulation;
    both.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -100 });
    advance(sim, 1);
    expect(sim.facing(0)).toBe(-1);
    expect(sim.trainSpeed[0]).toBe(100);
  });

  it("stays guarded on a branch whose switch is set straight once the train has turned round", () => {
    const both = session(branchingLine(), [
      ON_THE_BRANCH,
      { cars: 1, edge: FIRST_BRANCH_EDGE + 2 * (LEG_PIECES - 3) + 1, offsetLdu: 100 },
    ]);
    const sim = both.simulation;
    expect(both.apply({ kind: "reverse", train: 0 })).toBe(true);
    both.apply({ kind: "drive", train: 1, signedSpeedLduPerS: TOP_SPEED });
    advance(sim, 15);
    expect(sim.trainSpeed[1]).toBe(0);
    expect(sim.trainEdge[1]).toBe(ON_THE_BRANCH.edge + 1);
    expect(sim.trainOffset[1]).toBeCloseTo(STRAIGHT_LDU - ON_THE_BRANCH.offsetLdu, 3);
  });

  it("keeps a switch locked under a train after the train in front has left the same switch", () => {
    const both = session(branchingLine(), [
      { cars: 1, edge: FIRST_STRAIGHT_LEG_EDGE, offsetLdu: 200 },
      { cars: 1, edge: THROUGH_EDGE, offsetLdu: 200 },
    ]);
    both.apply({ kind: "drive", train: 0, signedSpeedLduPerS: TOP_SPEED });
    advance(both.simulation, 10);
    expect(both.simulation.trainEdge[0]).toBeGreaterThan(FIRST_STRAIGHT_LEG_EDGE + 2);
    expect(both.apply({ kind: "switch", switchIndex: 0, state: 1 })).toBe(false);
  });

  it("is guarded again behind a train put back on the rails", () => {
    const pieces = 12;
    const end = session(
      straights(ORIGIN, pieces),
      [
        { cars: 1, edge: 2 * (pieces - 1), offsetLdu: 0 },
        { cars: 1, edge: 8, offsetLdu: 0 },
      ],
      "derail",
    );
    const sim = end.simulation;
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: TOP_SPEED });
    advance(sim, 10);
    expect(end.apply({ kind: "rerail", train: 0 })).toBe(true);
    end.apply({ kind: "drive", train: 1, signedSpeedLduPerS: TOP_SPEED });
    advance(sim, 20);
    expect(sim.trainSpeed[1]).toBe(0);
    expect(alongStraights(sim, 1)).toBeCloseTo(pieces * STRAIGHT_LDU - CAR.lengthLdu, 3);
    end.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -100 });
    advance(sim, 1);
    expect(sim.facing(0)).toBe(-1);
  });

  it("lets a train turn round while another is pressed up against it on a curve", () => {
    const pieces = run(
      ORIGIN,
      Array.from({ length: 14 }, () => curve(800)),
    );
    for (let offsetLdu = 0; offsetLdu < 300; offsetLdu += 20) {
      const pressed = session(pieces, [
        { cars: 2, edge: 18, offsetLdu },
        { cars: 1, edge: 8, offsetLdu },
      ]);
      const sim = pressed.simulation;
      pressed.apply({ kind: "drive", train: 1, signedSpeedLduPerS: TOP_SPEED });
      advance(sim, 10);
      pressed.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 100 });
      advance(sim, 4 / SIM_TICK_HZ);
      pressed.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -100 });
      advance(sim, 1);
      expect(sim.facing(0)).toBe(-1);
    }
  });
});

describe("two trains on one line", () => {
  it("lets a train drive right up to one that has stopped with its rear just past a joint", () => {
    const short: number[] = [];
    for (let offsetLdu = 0; offsetLdu < STRAIGHT_LDU; offsetLdu += 10) {
      const both = session(straights(ORIGIN, 24), [
        { cars: 1, edge: 24, offsetLdu },
        { cars: 1, edge: 4, offsetLdu: 0 },
      ]);
      const sim = both.simulation;
      both.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 100 });
      advance(sim, 3);
      both.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 0 });
      advance(sim, 1);
      both.apply({ kind: "drive", train: 1, signedSpeedLduPerS: TOP_SPEED });
      advance(sim, 20);
      const gapLdu = alongStraights(sim, 0) - CAR.lengthLdu - alongStraights(sim, 1);
      if (gapLdu > 1) short.push(gapLdu);
    }
    expect(short).toEqual([]);
  });

  it("brakes both trains in time when they meet head-on, instead of stopping one dead", () => {
    const pieceLdu = 2 * STRAIGHT_LDU;
    const pieces = run(
      ORIGIN,
      Array.from({ length: 20 }, () => straight(pieceLdu)),
    );
    const hardest = [0, 0];
    for (let offsetLdu = 0; offsetLdu < pieceLdu; offsetLdu += 40) {
      const both = session(pieces, [
        { cars: 1, edge: 2, offsetLdu: 0 },
        { cars: 1, edge: 2 * (pieces.length - 3) + 1, offsetLdu },
      ]);
      const sim = both.simulation;
      const along = [0, 0];
      const speed = [0, 0];
      const step = (train: number): void => {
        const edge = sim.trainEdge[train] ?? 0;
        const passed = train === 0 ? edge >> 1 : pieces.length - 1 - (edge >> 1);
        const now = passed * pieceLdu + (sim.trainOffset[train] ?? 0);
        const moved = (now - (along[train] ?? 0)) * SIM_TICK_HZ;
        hardest[train] = Math.max(hardest[train] ?? 0, (speed[train] ?? 0) - moved);
        along[train] = now;
        speed[train] = moved;
      };
      both.apply({ kind: "drive", train: 0, signedSpeedLduPerS: TOP_SPEED });
      both.apply({ kind: "drive", train: 1, signedSpeedLduPerS: TOP_SPEED });
      sim.step();
      step(0);
      step(1);
      speed.fill(0);
      for (let tick = 0; tick < 25 * SIM_TICK_HZ; tick++) {
        sim.step();
        step(0);
        step(1);
      }
      expect([sim.trainSpeed[0], sim.trainSpeed[1]]).toEqual([0, 0]);
    }
    expect(Math.max(...hardest)).toBeLessThan(TOP_SPEED / 6);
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

function bodyCentres(sim: Simulation): number[][] {
  const count = sim.vehicles;
  const poses = new Float64Array(count * 15);
  sim.writePoses(null, 0, poses, 0);
  const order = sim.vehicleOrder();
  const centres: number[][] = Array.from({ length: count }, () => []);
  for (let v = 0; v < count; v++) {
    const original = order[v * 3] ?? v;
    centres[original] = [poses[v * 15] ?? 0, poses[v * 15 + 1] ?? 0];
  }
  return centres;
}

function stop(play: SimSession, train: number): void {
  play.apply({ kind: "drive", train, signedSpeedLduPerS: 0 });
  advance(play.simulation, 2);
}

describe("shunting in Play", () => {
  it.each([
    ["straight", () => straights(ORIGIN, 40)],
    [
      "curved",
      () =>
        run(
          ORIGIN,
          Array.from({ length: 40 }, (_, i) => ({
            kind: "arc" as const,
            radiusLdu: 1600,
            sweepRadians: (i % 2 === 0 ? 1 : -1) * EIGHTH_OF_HALF_TURN,
          })),
        ),
    ],
  ])("leaves cars standing and picks them up again on %s track", (_, track) => {
    for (const reversed of [false, true]) {
      const play = session(track(), [{ cars: 3, edge: 40, offsetLdu: 100, coupled: true }]);
      const sim = play.simulation;
      expect(!reversed || play.apply({ kind: "reverse", train: 0 })).toBe(true);
      const before = bodyCentres(sim);
      expect(play.apply({ kind: "uncouple", train: 0, cut: 1, keepRear: false })).toBe(true);
      const after = bodyCentres(sim);
      for (let v = 0; v < 3; v++) {
        expect(after[v]?.[0]).toBeCloseTo(before[v]?.[0] ?? NaN, 3);
        expect(after[v]?.[1]).toBeCloseTo(before[v]?.[1] ?? NaN, 3);
      }
      expect(sim.trains).toBe(2);
      expect(sim.coupling(0)?.train).toBe(1);

      play.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 200 });
      advance(sim, 3);
      stop(play, 0);
      const apart = bodyCentres(sim);
      expect(apart[1]).toEqual(after[1]);
      expect(apart[2]).toEqual(after[2]);
      expect(sim.coupling(0)).toBeNull();
      expect(play.apply({ kind: "couple", train: 0, other: 1 })).toBe(false);

      play.apply({ kind: "drive", train: 0, signedSpeedLduPerS: -200 });
      advance(sim, 8);
      stop(play, 0);
      expect(sim.coupling(0)?.train).toBe(1);
      expect(play.apply({ kind: "couple", train: 0, other: 1 })).toBe(true);
      expect(sim.active(1)).toBe(false);

      const joined = bodyCentres(sim);
      play.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 200 });
      advance(sim, 3);
      const moved = bodyCentres(sim);
      for (let v = 0; v < 3; v++) {
        expect(
          Math.hypot(
            (moved[v]?.[0] ?? 0) - (joined[v]?.[0] ?? 0),
            (moved[v]?.[1] ?? 0) - (joined[v]?.[1] ?? 0),
          ),
        ).toBeGreaterThan(100);
      }
    }
  });

  it.each([false, true])(
    "couples to a parked train ahead when that train faces the other way: %s",
    (facingOtherWay) => {
      const parked = facingOtherWay
        ? { cars: 2, edge: 2 * 20 + 1, offsetLdu: STRAIGHT_LDU - 100, coupled: true }
        : { cars: 2, edge: 2 * 24, offsetLdu: 60, coupled: true };
      const play = session(straights(ORIGIN, 40), [
        { cars: 1, edge: 2 * 12, offsetLdu: 0, coupled: true },
        parked,
      ]);
      const sim = play.simulation;
      play.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 400 });
      advance(sim, 15);
      expect(sim.trainSpeed[0]).toBe(0);
      const before = bodyCentres(sim);
      expect(sim.coupling(0)).toEqual({ train: 1, ahead: true, turned: facingOtherWay });
      expect(play.apply({ kind: "couple", train: 0, other: 1 })).toBe(true);
      const after = bodyCentres(sim);
      for (let v = 0; v < 3; v++) {
        expect(after[v]?.[0]).toBeCloseTo(before[v]?.[0] ?? NaN, 3);
        expect(after[v]?.[1]).toBeCloseTo(before[v]?.[1] ?? NaN, 3);
      }
      play.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 200 });
      advance(sim, 3);
      const moved = bodyCentres(sim);
      for (let v = 0; v < 3; v++) {
        expect((moved[v]?.[0] ?? 0) - (after[v]?.[0] ?? 0)).toBeGreaterThan(100);
      }
    },
  );

  it("refuses to couple to an end without a coupler or while moving", () => {
    const bare = session(straights(ORIGIN, 40), [
      { cars: 1, edge: 20, offsetLdu: 0, coupled: true },
      { cars: 1, edge: 16, offsetLdu: 40, coupled: true, bareFront: true },
    ]);
    const sim = bare.simulation;
    expect(alongStraights(sim, 0) - 600).toBe(alongStraights(sim, 1));
    expect(sim.coupling(0)).toBeNull();
    expect(bare.apply({ kind: "couple", train: 0, other: 1 })).toBe(false);

    const moving = session(straights(ORIGIN, 40), [
      { cars: 2, edge: 20, offsetLdu: 0, coupled: true },
    ]);
    moving.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 200 });
    advance(moving.simulation, 1);
    expect(moving.apply({ kind: "uncouple", train: 0, cut: 1, keepRear: false })).toBe(false);
  });

  it("refuses to couple across a gap on the preceding track piece", () => {
    const play = session(straights(ORIGIN, 20), [
      { cars: 1, edge: 2 * 9, offsetLdu: 280, coupled: true },
      { cars: 1, edge: 2 * 7, offsetLdu: 100, coupled: true },
    ]);
    const sim = play.simulation;
    const before = bodyCentres(sim);
    expect(sim.coupling(0)).toBeNull();
    expect(sim.coupling(1)).toBeNull();
    expect(play.apply({ kind: "couple", train: 0, other: 1 })).toBe(false);
    expect(bodyCentres(sim)).toEqual(before);

    play.apply({ kind: "drive", train: 1, signedSpeedLduPerS: 200 });
    advance(sim, 5);
    stop(play, 1);
    expect(sim.coupling(0)?.train).toBe(1);
    expect(play.apply({ kind: "couple", train: 0, other: 1 })).toBe(true);
  });

  it("keeps a switch locked while uncoupled cars stand on it", () => {
    const play = session(branchingLine(), [
      { cars: 2, edge: THROUGH_EDGE, offsetLdu: 640, coupled: true },
    ]);
    const sim = play.simulation;
    expect(play.apply({ kind: "switch", switchIndex: 0, state: 1 })).toBe(false);
    expect(play.apply({ kind: "uncouple", train: 0, cut: 1, keepRear: false })).toBe(true);
    play.apply({ kind: "drive", train: 0, signedSpeedLduPerS: 400 });
    advance(sim, 8);
    expect(play.apply({ kind: "switch", switchIndex: 0, state: 1 })).toBe(false);
  });
});
