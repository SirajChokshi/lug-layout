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
    piece.routes.flatMap(({ from, to }, route) => {
      const first = at(firstEnd, placement);
      return [
        { placement, route, from: first + from, to: first + to },
        { placement, route, from: first + to, to: first + from },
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
const LEAD_PIECES = 4;
const LEG_PIECES = 8;
const THROUGH_EDGE = 2 * LEAD_PIECES;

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
      expect(play.apply({ kind: "drive", train: 1, signedSpeedLduPerS: 0 })).toBe(false);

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

  it("leaves newly uncoupled cars on the rails when another train has derailed", () => {
    const parallel = { ...ORIGIN, z: 1000 };
    const play = session(
      [...straights(ORIGIN, 6), ...straights(parallel, 20)],
      [
        { cars: 1, edge: 10, offsetLdu: 100 },
        { cars: 3, edge: 12 + 2 * 15, offsetLdu: 100, coupled: true },
      ],
      "derail",
    );
    const sim = play.simulation;
    play.apply({ kind: "drive", train: 0, signedSpeedLduPerS: TOP_SPEED });
    advance(sim, 5);
    expect(sim.derailed(0)).toBe(true);

    expect(play.apply({ kind: "uncouple", train: 1, cut: 1, keepRear: false })).toBe(true);
    expect([sim.derailed(0), sim.derailed(1), sim.derailed(2)]).toEqual([true, false, false]);
    const before = bodyCentres(sim);
    expect(play.apply({ kind: "drive", train: 2, signedSpeedLduPerS: -200 })).toBe(true);
    advance(sim, 2);
    expect(bodyCentres(sim)[3]).not.toEqual(before[3]);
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
