import {
  GEOMETRY_FIELDS,
  NO_SWITCH,
  RailNetwork,
  RailRun,
  RunningGearPoser,
  VEHICLE_POSE_FLOATS,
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
import { describe, expect, it } from "vitest";
import { fixtureBundleLoader } from "../edit/fixture-model.test-support.ts";
import { consistVehicles } from "./consist.ts";

const ARTICULATED_WELL_CAR = "10170-1";
const RAIL = "ldraw:74746";
const CURVE: SimPathSegment = { kind: "arc", radiusLdu: 800, sweepRadians: Math.PI / 8 };
const CURVE_PIECES = 12;
const STANDS_AT_LDU = 300;
const POSE_LDU = 1e-6;
const FRONT_BOGIE = 3;
const REAR_BOGIE = 6;

interface TruckPose {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

function curvedRun(): RailRun {
  const routes: SimRoute[] = [];
  let at: PlanPose = { x: 0, z: 0, heading: 0 };
  for (let piece = 0; piece < CURVE_PIECES; piece++) {
    const to = segmentsEnd(at, placeSegments(at, [CURVE]));
    routes.push({ from: at, to, segments: [CURVE] });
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

describe("an articulated car on a curve", () => {
  it.each([false, true])(
    "poses the truck its two halves share at one place from either half, facing either way (reversed %s)",
    async (reversed) => {
      const { model } = await fixtureBundleLoader().loadModel("standard", ARTICULATED_WELL_CAR);
      const halves = consistVehicles(model, ARTICULATED_WELL_CAR, reversed, RAIL);
      const geometry = new Float64Array(halves.length * GEOMETRY_FIELDS);
      halves.forEach((half, v) => {
        const shape = half.spec.geometry;
        if (!shape) throw new Error(`half ${v} has no running gear geometry`);
        packGeometry(shape, geometry, v * GEOMETRY_FIELDS);
      });
      const length = halves.reduce((sum, half) => sum + half.spec.lengthLdu, 0);
      const run = curvedRun();
      expect(run.standAt(forwardEdge(CURVE_PIECES - 1), STANDS_AT_LDU, length)).toBe(true);
      const poses = new Float64Array(halves.length * VEHICLE_POSE_FLOATS);
      new RunningGearPoser().writeTrain(
        run,
        geometry,
        Int32Array.from(halves, (_, v) => v * GEOMETRY_FIELDS),
        0,
        halves.length,
        false,
        null,
        0,
        poses,
        0,
        new Float64Array(1),
        0,
      );

      const [leading, trailing] = halves.map((half) => half.spec.geometry);
      if (!leading || !trailing) throw new Error("the car runs as two halves");
      const ahead = truckCentre(poses, 0, REAR_BOGIE, leading.rear);
      const behind = truckCentre(poses, 1, FRONT_BOGIE, trailing.front);
      expect(halves.length).toBe(2);
      expect(
        [ahead.x - behind.x, ahead.z - behind.z, ahead.yaw - behind.yaw].map(Math.abs),
      ).toEqual([0, 0, 0].map(() => expect.closeTo(0, -Math.log10(POSE_LDU))));
    },
    60_000,
  );
});
