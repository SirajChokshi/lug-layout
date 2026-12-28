import {
  backwardEdge,
  buildSimTrack,
  forwardEdge,
  NO_SWITCH,
  placeSegments,
  RAIL_SPOT_FLOATS,
  RailNetwork,
  segmentsEnd,
  SOLID_BOX_FLOATS,
  SPOT_DISTANCE,
  type PlanPose,
  type SimPathSegment,
  type SimRoute,
} from "@brr/domain";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  installTestLayoutKernel,
  layoutEngine,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { playObstacleQuery } from "./play-model-query.ts";

const BOXES = 10_000;
const REACH = 200;
const PAST_ENDS = 260;
const SPREAD = 3000;

it("picks the boxes near a user's curved line or past its open ends as the nearest centreline point does, on the first and the next batch", async () => {
  const path: SimPathSegment[] = [
    { kind: "straight", lengthLdu: 640 },
    { kind: "arc", radiusLdu: 800, sweepRadians: Math.PI / 4 },
    { kind: "arc", radiusLdu: 600, sweepRadians: -Math.PI / 3 },
    { kind: "arc", radiusLdu: 400, sweepRadians: Math.PI },
  ];
  const routes: SimRoute[] = [];
  let at: PlanPose = { x: -800, z: -300, heading: 0.2 };
  for (const segment of path) {
    const to = segmentsEnd(at, placeSegments(at, [segment]));
    routes.push({ from: at, to, segments: [segment] });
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
  const start = routes[0]?.from ?? at;
  const endXLdu = Float64Array.of(start.x, at.x);
  const endZLdu = Float64Array.of(start.z, at.z);
  const rails = { simTrack: track, graph: { openEnds: Int32Array.of(0, 1), endXLdu, endZLdu } };
  const network = new RailNetwork(track, new Uint8Array(0));
  const spot = new Float64Array(RAIL_SPOT_FLOATS);
  let state = 0x51ab;
  const random = (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  const boxes = new Float64Array(BOXES * SOLID_BOX_FLOATS);
  const expected = new Float64Array(BOXES);
  for (let b = 0; b < BOXES; b++) {
    const x = (random() - 0.5) * SPREAD;
    const z = (random() - 0.5) * SPREAD;
    const half = random() * 150;
    boxes.set([x - half, 0, z - half, x + half, 24, z + half], b * SOLID_BOX_FLOATS);
    const radius = Math.sqrt(2 * half * half);
    network.nearest(x, z, spot);
    const nearTrack = (spot[SPOT_DISTANCE] ?? 0) - radius < REACH;
    const pastEnd = [0, 1].some(
      (e) => Math.hypot(x - (endXLdu[e] ?? 0), z - (endZLdu[e] ?? 0)) < radius + REACH + PAST_ENDS,
    );
    expected[b] = nearTrack || pastEnd ? 1 : 0;
  }
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker.start,
      layoutDrive: worker.drive,
    }),
  );
  await installTestLayoutKernel(container);
  const select = playObstacleQuery(container.get(LAYOUT_LINK), rails, PAST_ENDS);

  expect(await select(boxes, REACH, 0, true)).toEqual(expected);
  expect(await select(boxes, REACH, 0, false)).toEqual(expected);
  const near = expected.reduce((sum, picked) => sum + picked, 0);
  expect(near).toBeGreaterThan(BOXES / 10);
  expect(near).toBeLessThan(BOXES - BOXES / 10);
});
