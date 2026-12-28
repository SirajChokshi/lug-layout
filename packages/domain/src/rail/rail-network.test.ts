import { describe, expect, it } from "vitest";
import { NO_SWITCH } from "../track/track-graph.ts";
import {
  placeSegments,
  segmentsEnd,
  type PlanPose,
  type SimPathSegment,
} from "./route-geometry.ts";
import {
  RAIL_AIM_FLOATS,
  RAIL_SPOT_FLOATS,
  RailNetwork,
  RailRun,
  SPOT_DISTANCE,
  SPOT_EDGE,
  SPOT_OFFSET,
} from "./rail-network.ts";
import {
  backwardEdge,
  buildSimTrack,
  forwardEdge,
  type SimRoute,
  type TrackLift,
} from "./sim-track.ts";

const RADIUS = 800;
const STRAIGHT_LDU = 320;
const STRAIGHT: SimPathSegment = { kind: "straight", lengthLdu: STRAIGHT_LDU };
const LEFT: SimPathSegment = { kind: "arc", radiusLdu: RADIUS, sweepRadians: Math.PI / 8 };
const RIGHT: SimPathSegment = { kind: "arc", radiusLdu: RADIUS, sweepRadians: -Math.PI / 8 };

const START: PlanPose = { x: 100, z: -40, heading: 0.3 };

function chain(segments: ReadonlyArray<SimPathSegment>, from: PlanPose): SimRoute[] {
  const routes: SimRoute[] = [];
  let at = from;
  for (const segment of segments) {
    const to = segmentsEnd(at, placeSegments(at, [segment]));
    routes.push({ from: at, to, segments: [segment] });
    at = to;
  }
  return routes;
}

function network(
  segments: ReadonlyArray<SimPathSegment>,
  closed: boolean,
  from: PlanPose = START,
): RailNetwork {
  const count = segments.length;
  const successors: number[][] = [];
  for (let r = 0; r < count; r++) {
    const next = r + 1 < count || closed ? [forwardEdge((r + 1) % count)] : [];
    const previous = r > 0 || closed ? [backwardEdge((r + count - 1) % count)] : [];
    successors.push(next, previous);
  }
  const { track } = buildSimTrack({
    routes: chain(segments, from),
    successors,
    switchOfEdge: successors.map(() => NO_SWITCH),
    switchCount: 0,
  });
  return new RailNetwork(track, new Uint8Array(0));
}

const OPEN_LINE = [STRAIGHT, LEFT, LEFT, STRAIGHT, RIGHT, STRAIGHT];
const LINE_LDU = 3 * STRAIGHT_LDU + (3 * RADIUS * Math.PI) / 8;
const OVAL = [
  ...Array.from({ length: 8 }, () => LEFT),
  STRAIGHT,
  STRAIGHT,
  ...Array.from({ length: 8 }, () => LEFT),
  STRAIGHT,
  STRAIGHT,
];

function along(rails: RailNetwork, edge: number, offset: number): number {
  let before = 0;
  for (let e = edge & ~1; e > 0; e -= 2) before += rails.edgeLength(e - 2);
  return edge % 2 === 0 ? before + offset : before + rails.edgeLength(edge) - offset;
}

describe("RailNetwork", () => {
  it("finds the exact centreline point beside any point off a straight or a curve, on either side", () => {
    const rails = network(OPEN_LINE, false);
    const spot = new Float64Array(RAIL_SPOT_FLOATS);
    const sample = new Float64Array(2);
    const behind = new Float64Array(2);
    const ahead = new Float64Array(2);
    const misses: number[] = [];
    for (let route = 0; route < OPEN_LINE.length; route++) {
      const edge = forwardEdge(route);
      const length = rails.edgeLength(edge);
      for (const fraction of [0.1, 0.5, 0.9]) {
        for (const side of [-1, 1]) {
          sample[0] = fraction * length;
          rails.point(edge, sample, 0);
          behind[0] = fraction * length - 1;
          rails.point(edge, behind, 0);
          ahead[0] = fraction * length + 1;
          rails.point(edge, ahead, 0);
          const dx = (ahead[0] ?? 0) - (behind[0] ?? 0);
          const dz = (ahead[1] ?? 0) - (behind[1] ?? 0);
          const norm = Math.hypot(dx, dz);
          const offAxis = side * 60;
          const found = rails.nearest(
            (sample[0] ?? 0) - (dz / norm) * offAxis,
            (sample[1] ?? 0) + (dx / norm) * offAxis,
            spot,
          );
          misses.push(
            !found || spot[SPOT_EDGE] !== edge
              ? Number.POSITIVE_INFINITY
              : Math.max(
                  Math.abs((spot[SPOT_OFFSET] ?? 0) - fraction * length),
                  Math.abs((spot[SPOT_DISTANCE] ?? 0) - Math.abs(offAxis)),
                ),
          );
        }
      }
    }
    expect(Math.max(...misses)).toBeLessThan(1e-6);
  });

  it("centres a consist on the aimed point, and slides it back from an open end so it still fits, with the head on a whole LDU", () => {
    const rails = network(OPEN_LINE, false);
    const spot = new Float64Array(RAIL_SPOT_FLOATS);
    const consist = 700;
    const seat = (route: number, offset: number) => {
      const ok = rails.seat(forwardEdge(route), offset, consist, spot);
      const edge = spot[SPOT_EDGE] ?? 0;
      const head = spot[SPOT_OFFSET] ?? 0;
      return {
        ok,
        wholeLdu: Number.isInteger(head),
        headAlong: along(rails, edge, head),
        behind: rails.reachBehind(edge, head, consist),
      };
    };
    const middle = seat(2, 50);
    const nearEnd = seat(5, STRAIGHT_LDU - 10);
    const nearStart = seat(0, 10);

    expect(middle.ok && middle.wholeLdu).toBe(true);
    expect(
      Math.abs(middle.headAlong - (along(rails, forwardEdge(2), 50) + consist / 2)),
    ).toBeLessThanOrEqual(1);
    expect(nearEnd).toMatchObject({ ok: true, wholeLdu: true });
    expect(nearEnd.headAlong).toBeCloseTo(LINE_LDU, 9);
    expect(nearStart).toMatchObject({ ok: true, wholeLdu: true });
    expect(nearStart.headAlong).toBeGreaterThanOrEqual(consist);
    expect(nearStart.headAlong).toBeLessThan(consist + 1);
    expect([middle, nearEnd, nearStart].every((s) => s.behind >= consist)).toBe(true);
  });

  it("refuses a consist longer than the run it is aimed at", () => {
    const rails = network(OPEN_LINE, false);
    const spot = new Float64Array(RAIL_SPOT_FLOATS);

    expect(rails.seat(forwardEdge(2), 50, Math.ceil(LINE_LDU), spot)).toBe(false);
    expect(rails.seat(forwardEdge(2), 50, Math.floor(LINE_LDU) - 1, spot)).toBe(true);
  });

  it("travels a loop backwards as well as forwards, so a consist seats across the join of a closed oval", () => {
    const rails = network(OVAL, true);
    const spot = new Float64Array(RAIL_SPOT_FLOATS);

    expect(rails.seat(backwardEdge(0), 20, 900, spot)).toBe(true);
    expect(spot[SPOT_EDGE]).toBe(backwardEdge(OVAL.length - 1));
  });
});

describe("RailRun", () => {
  it("samples the track behind the head the way the track itself places points, across edges", () => {
    const rails = network(OPEN_LINE, false);
    const run = new RailRun(rails);
    const io = new Float64Array(2);
    const expected = new Float64Array(2);
    const headEdge = forwardEdge(4);
    const headOffset = 100;
    run.standAt(headEdge, headOffset, 900);
    const misses: number[] = [];
    for (const behind of [0, 50, 100, 350, 700, 900]) {
      io[0] = behind;
      run.pointBehind(io, 0);
      let edge = headEdge;
      let offset = headOffset - behind;
      while (offset < 0) {
        edge -= 2;
        offset += rails.edgeLength(edge);
      }
      expected[0] = offset;
      rails.point(edge, expected, 0);
      misses.push(Math.hypot((io[0] ?? 0) - (expected[0] ?? 0), (io[1] ?? 0) - (expected[1] ?? 0)));
    }
    expect(Math.max(...misses)).toBeLessThan(1e-9);
  });

  it("refuses to stand a consist that would wrap round a loop onto its own track", () => {
    const rails = network(OVAL, true);
    const run = new RailRun(rails);
    let loop = 0;
    for (let edge = 0; edge < rails.edgeCount; edge += 2) loop += rails.edgeLength(edge);

    expect(run.standAt(forwardEdge(3), 10, loop - 400)).toBe(true);
    expect(run.standAt(forwardEdge(3), 10, loop + 10)).toBe(false);
  });
});

const RAIL_TOP = 26;
const REACH = 80;
const EYE = { x: 160, y: 1500, z: 1500 };

function lines(lifts: ReadonlyArray<{ z: number; x?: number; lift?: TrackLift }>): RailNetwork {
  const routes = lifts.map(({ z, x = 0, lift }): SimRoute => {
    const from = { x, z, heading: 0 };
    const to = segmentsEnd(from, placeSegments(from, [STRAIGHT]));
    return lift ? { from, to, segments: [STRAIGHT], lift } : { from, to, segments: [STRAIGHT] };
  });
  const ends = routes.flatMap((): number[][] => [[], []]);
  const { track } = buildSimTrack({
    routes,
    successors: ends,
    switchOfEdge: ends.map(() => NO_SWITCH),
    switchCount: 0,
  });
  return new RailNetwork(track, new Uint8Array(0));
}

function pointedAt(rails: RailNetwork, x: number, y: number, z: number): number[] | null {
  const ray = new Float64Array([EYE.x, EYE.y, EYE.z, x - EYE.x, y - EYE.y, z - EYE.z]);
  const spot = new Float64Array(RAIL_AIM_FLOATS);
  if (!rails.nearestUnderRay(ray, RAIL_TOP, REACH, spot)) return null;
  return [spot[SPOT_EDGE] ?? -1, spot[SPOT_OFFSET] ?? 0, spot[SPOT_DISTANCE] ?? 0];
}

function level(baseLdu: number): TrackLift {
  return { baseLdu, gx: 0, gz: 0, lowX: 0, lowZ: 0 };
}

describe("the rail under a pointer", () => {
  it("is the raised track where it's drawn, not what lies on the ground behind it", () => {
    const rails = lines([{ z: 0 }, { z: 600, lift: level(192) }]);
    const raised = pointedAt(rails, 100, RAIL_TOP + 192, 600);
    expect(raised?.[0]).toBe(forwardEdge(1));
    expect(raised?.[1]).toBeCloseTo(100, 9);
    expect(raised?.[2]).toBeCloseTo(0, 9);
    expect(pointedAt(rails, 100, RAIL_TOP, 0)?.[0]).toBe(forwardEdge(0));
  });

  it("is the bridge where a bridge hides the line below", () => {
    const hidden = { y: RAIL_TOP, z: 0 };
    const height = 192;
    const z = hidden.z + ((EYE.z - hidden.z) * height) / (EYE.y - hidden.y);
    for (const order of [
      [{ z: 0 }, { z, lift: level(height) }],
      [{ z, lift: level(height) }, { z: 0 }],
    ]) {
      const bridge = forwardEdge(order.findIndex((line) => line.lift !== undefined));
      expect(pointedAt(lines(order), 100, hidden.y, hidden.z)?.[0]).toBe(bridge);
    }
  });

  it("follows a ramp's own slope, on each piece up to its joint", () => {
    const slope = 0.1;
    const ramp = (lowX: number, baseLdu: number): TrackLift => ({
      baseLdu,
      gx: slope,
      gz: 0,
      lowX,
      lowZ: 0,
    });
    const rails = lines([
      { z: 0, x: 0, lift: ramp(0, 0) },
      { z: 0, x: STRAIGHT_LDU, lift: level(STRAIGHT_LDU * slope) },
    ]);
    for (const x of [1, 150, STRAIGHT_LDU - 1, STRAIGHT_LDU + 1, 500]) {
      const lift = Math.min(x, STRAIGHT_LDU) * slope;
      const spot = pointedAt(rails, x, RAIL_TOP + lift, 0);
      expect(spot?.[0]).toBe(forwardEdge(x < STRAIGHT_LDU ? 0 : 1));
      expect(spot?.[1]).toBeCloseTo(x % STRAIGHT_LDU, 6);
    }
  });

  it("is nothing past the reach of every rail, or above the horizon", () => {
    const rails = lines([{ z: 0 }]);
    expect(pointedAt(rails, 100, RAIL_TOP, REACH + 1)).toBeNull();
    expect(pointedAt(rails, 100, EYE.y + 1, 0)).toBeNull();
  });
});
