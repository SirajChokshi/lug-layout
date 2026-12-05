import { setFlagsFromString } from "node:v8";
import {
  BoxGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
} from "three/webgpu";
import { afterAll, beforeAll, expect, it } from "vitest";
import { COLOR_CHANNELS } from "../scene-backend.ts";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import { TransparentInstanceOrder } from "./transparent-instance-order.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const INSTANCES = 16;
const SPACING_LDU = 40;
const EYE_DISTANCE_LDU = 1_000;
const WARM_UP_REORDERS = 50_000;
const MEASURED_REORDERS = 50_000;

beforeAll(() => {
  setFlagsFromString("--no-turbo-inlining --no-maglev-inlining");
});

afterAll(() => {
  setFlagsFromString("--turbo-inlining --maglev-inlining");
});

function eyeAt(z: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(40, 1, 10, 10_000);
  camera.position.set(0, EYE_DISTANCE_LDU / 4, z);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

it("orders a transparent batch back to front without allocating once warm even when V8 inlines nothing, as the camera moves to the other side and back on every call", () => {
  const sourceMatrices = new Float32Array(INSTANCES * MATRIX4_FLOATS);
  const matrix = new Matrix4();
  for (let item = 0; item < INSTANCES; item++) {
    const z = (item - INSTANCES / 2) * SPACING_LDU;
    sourceMatrices.set(matrix.makeTranslation(0, 0, z).elements, item * MATRIX4_FLOATS);
  }
  const order = new TransparentInstanceOrder(
    sourceMatrices,
    new Float32Array(INSTANCES * COLOR_CHANNELS).fill(0.5),
    new Uint32Array(INSTANCES),
  );
  const geometry = new BoxGeometry(20, 24, 20);
  geometry.computeBoundingSphere();
  const mesh = new InstancedMesh(
    geometry,
    new MeshStandardNodeMaterial({ transparent: true, opacity: 0.5 }),
    INSTANCES,
  );
  mesh.instanceMatrix = order.matrices;
  mesh.updateMatrixWorld();
  const front = eyeAt(EYE_DISTANCE_LDU);
  const behind = eyeAt(-EYE_DISTANCE_LDU);
  const reorder = (reorders: number): void => {
    for (let call = 0; call < reorders; call += 2) {
      order.order(front, mesh);
      order.order(behind, mesh);
    }
  };
  reorder(WARM_UP_REORDERS);
  const uploadsBefore = order.matrices.version;
  const { bytes, collections } = youngAllocatedBy(() => reorder(MEASURED_REORDERS));

  expect({
    reordered: order.matrices.version - uploadsBefore,
    bytesPerReorder: Math.round(bytes / MEASURED_REORDERS),
    collections,
  }).toEqual({ reordered: MEASURED_REORDERS, bytesPerReorder: 0, collections: 0 });
});
