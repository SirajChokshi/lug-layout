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
  type VehicleGeometry,
} from "@brr/domain";
import { ZETA16_STEP_RADIANS } from "@brr/math";
import type { VehicleSpec } from "@brr/sim";
import { describe, expect, it } from "vitest";
import { ASSET_FETCHER, PART_BUNDLE_LOADER, type PartVehicle } from "@brr/catalog";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher, fixtureBundleLoader } from "../edit/fixture-model.test-support.ts";
import { consistVehicles, vehicleSpec } from "./consist.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";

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

interface PosedBodies {
  readonly poses: Float64Array;
  readonly shapes: ReadonlyArray<VehicleGeometry>;
}

function posedOn(run: RailRun, specs: ReadonlyArray<VehicleSpec>): PosedBodies {
  const geometry = new Float64Array(specs.length * GEOMETRY_FIELDS);
  const shapes = specs.map(({ geometry: shape }, v) => {
    if (!shape) throw new Error(`body ${v} has no running gear geometry`);
    packGeometry(shape, geometry, v * GEOMETRY_FIELDS);
    return shape;
  });
  const length = specs.reduce((sum, spec) => sum + spec.lengthLdu, 0);
  expect(run.standAt(forwardEdge(CURVE_PIECES - 1), STANDS_AT_LDU, length)).toBe(true);
  const poses = new Float64Array(specs.length * VEHICLE_POSE_FLOATS);
  new RunningGearPoser().writeTrain(
    run,
    geometry,
    Int32Array.from(specs, (_, v) => v * GEOMETRY_FIELDS),
    0,
    specs.length,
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
  return { poses, shapes };
}

const MY_ENGINE = "my-engine-with-a-pony-truck.ldr";
const MY_ENGINE_LINES = [
  "1 4 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat",
  "1 7 140 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat",
  "1 0 140 -63 0 1 0 0 0 1 0 0 0 1 3032.dat",
  "1 0 170 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat",
  "1 7 -140 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat",
  "1 0 -140 -63 0 1 0 0 0 1 0 0 0 1 3032.dat",
  "1 0 -170 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat",
  "1 0 -110 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat",
];
const RAIL_DIGITS = 2;

async function myEngine(): Promise<PartVehicle> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  const imported = await new InThreadModelImporter(loader, servedConnectors(loader)).importText(
    MY_ENGINE,
    [
      `0 ${MY_ENGINE}`,
      `0 Name: ${MY_ENGINE}`,
      "0 Author: lug-layout test",
      ...MY_ENGINE_LINES,
      "",
    ].join("\n"),
  );
  const engine = imported.bake?.vehicles[0];
  if (!engine) throw new Error(`${MY_ENGINE} has no vehicle: ${imported.report.vehicleIssue}`);
  return engine;
}

it("stands the one-axle pony truck of a builder's own engine over the rails and square to them on a curve, whichever way the engine faces", async () => {
  const engine = await myEngine();
  const curve = await tightestCurve();
  if (curve.kind !== "arc") throw new Error("the tightest curve is no arc");
  const { radiusLdu } = curve;

  const ponyTrucks = [false, true].map((reversed) => {
    const spec = vehicleSpec(engine, reversed);
    const { poses, shapes } = posedOn(curvedRun(curve), [spec]);
    const [shape] = shapes;
    if (!shape) throw new Error("the engine wasn't posed");
    const pony = reversed
      ? truckCentre(poses, 0, VEHICLE_POSE_REAR_BOGIE, shape.rear)
      : truckCentre(poses, 0, VEHICLE_POSE_FRONT_BOGIE, shape.front);
    const across = radiusLdu - pony.z;
    return {
      reversed,
      asideLdu: Math.hypot(pony.x, across) - radiusLdu,
      askew: Math.sin(pony.yaw - Math.atan2(pony.x, across)),
    };
  });

  expect(engine.bogies.map((bogie) => bogie.axles.length)).toEqual([1, 2]);
  expect(ponyTrucks).toEqual(
    [false, true].map((reversed) => ({
      reversed,
      asideLdu: expect.closeTo(0, RAIL_DIGITS),
      askew: expect.closeTo(0, RAIL_DIGITS),
    })),
  );
}, 60_000);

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
      const { poses, shapes } = posedOn(
        curvedRun(await tightestCurve()),
        bodies.map((body) => body.spec),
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
