import {
  GEOMETRY_FIELDS,
  NO_SWITCH,
  RailNetwork,
  RailRun,
  RunningGearPoser,
  VEHICLE_POSE_FLOATS,
  VEHICLE_POSE_FRONT_BOGIE,
  VEHICLE_POSE_REAR_BOGIE,
  backwardEdge,
  buildSimTrack,
  forwardEdge,
  packGeometry,
  placeSegments,
  segmentsEnd,
  type GuideGeometry,
  type PlanPose,
  type SimPathSegment,
  type SimRoute,
} from "@brr/domain";
import { ZETA16_STEP_RADIANS } from "@brr/math";
import { describe, expect, it } from "vitest";
import { fixtureBundleLoader } from "../edit/fixture-model.test-support.ts";
import { consistVehicles } from "./consist.ts";

const ARTICULATED_WELL_CAR = "10170-1";
const MY_ARTICULATED_TRAIN = "my-articulated-turntable-train";
const RAIL = "ldraw:74746";
const CURVE_PIECES = 12;
const STANDS_AT_LDU = 300;
const POSE_LDU = 1e-6;

interface TruckPose {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

async function tightestCurve(): Promise<SimPathSegment> {
  const context = await fixtureBundleLoader().importContext("standard");
  const radiusLdu = context.vehicles?.railHeads.find(
    (head) => head.railPart === RAIL,
  )?.tightestCurveLdu;
  if (radiusLdu === undefined || radiusLdu === null) {
    throw new Error(`the fixture bundle names no tightest curve for ${RAIL}`);
  }
  return { kind: "arc", radiusLdu, sweepRadians: ZETA16_STEP_RADIANS };
}

function curvedRun(curve: SimPathSegment): RailRun {
  const routes: SimRoute[] = [];
  let at: PlanPose = { x: 0, z: 0, heading: 0 };
  for (let piece = 0; piece < CURVE_PIECES; piece++) {
    const to = segmentsEnd(at, placeSegments(at, [curve]));
    routes.push({ from: at, to, segments: [curve] });
    at = to;
  }
  const successors = routes.flatMap((_, r) => [
    r + 1 < routes.length ? [forwardEdge(r + 1)] : [],
    r > 0 ? [backwardEdge(r - 1)] : [],
  ]);
  const { track } = buildSimTrack({
    routes,
    successors,
    switchOfEdge: successors.map(() => NO_SWITCH),
    switchCount: 0,
  });
  return new RailRun(new RailNetwork(track, new Uint8Array(0)));
}

function truckCentre(
  poses: Float64Array,
  vehicle: number,
  rigid: number,
  guide: GuideGeometry,
): TruckPose {
  const at = vehicle * VEHICLE_POSE_FLOATS + rigid;
  const yaw = poses[at + 2] ?? 0;
  const ahead = (guide.leadAxleXLdu + guide.trailAxleXLdu) / 2 - guide.pivotXLdu;
  const aside = guide.axleZLdu - guide.pivotZLdu;
  return {
    x: (poses[at] ?? 0) + ahead * Math.cos(yaw) - aside * Math.sin(yaw),
    z: (poses[at + 1] ?? 0) + ahead * Math.sin(yaw) + aside * Math.cos(yaw),
    yaw,
  };
}

describe("articulated stock on its rail's tightest curve", () => {
  it.each([
    { model: ARTICULATED_WELL_CAR, vehicles: 2, reversed: false },
    { model: ARTICULATED_WELL_CAR, vehicles: 2, reversed: true },
    { model: MY_ARTICULATED_TRAIN, vehicles: 3, reversed: false },
    { model: MY_ARTICULATED_TRAIN, vehicles: 3, reversed: true },
  ])(
    "poses each truck two of $model's bodies share at one place from either body (reversed $reversed)",
    async ({ model: name, vehicles, reversed }) => {
      const { model } = await fixtureBundleLoader().loadModel("standard", name);
      const bodies = consistVehicles(model, name, reversed, RAIL);
      const geometry = new Float64Array(bodies.length * GEOMETRY_FIELDS);
      const shapes = bodies.map((body, v) => {
        const shape = body.spec.geometry;
        if (!shape) throw new Error(`body ${v} of ${name} has no running gear geometry`);
        packGeometry(shape, geometry, v * GEOMETRY_FIELDS);
        return shape;
      });
      const length = bodies.reduce((sum, body) => sum + body.spec.lengthLdu, 0);
      const run = curvedRun(await tightestCurve());
      expect(run.standAt(forwardEdge(CURVE_PIECES - 1), STANDS_AT_LDU, length)).toBe(true);
      const poses = new Float64Array(bodies.length * VEHICLE_POSE_FLOATS);
      new RunningGearPoser().writeTrain(
        run,
        geometry,
        Int32Array.from(bodies, (_, v) => v * GEOMETRY_FIELDS),
        0,
        bodies.length,
        false,
        null,
        0,
        poses,
        0,
        new Float64Array(1),
        0,
        null,
        0,
      );

      expect(bodies.length).toBe(vehicles);
      for (let v = 0; v + 1 < shapes.length; v++) {
        const leading = shapes[v];
        const trailing = shapes[v + 1];
        if (!leading || !trailing) throw new Error(`${name} has no body ${v + 1}`);
        const ahead = truckCentre(poses, v, VEHICLE_POSE_REAR_BOGIE, leading.rear);
        const behind = truckCentre(poses, v + 1, VEHICLE_POSE_FRONT_BOGIE, trailing.front);
        expect(
          [ahead.x - behind.x, ahead.z - behind.z, ahead.yaw - behind.yaw].map(Math.abs),
        ).toEqual([0, 0, 0].map(() => expect.closeTo(0, -Math.log10(POSE_LDU))));
      }
    },
    60_000,
  );
});
