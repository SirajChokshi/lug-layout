import { allocationWindows } from "@brr/config/allocation";
import {
  BoxGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
} from "three/webgpu";
import { expect, it } from "vitest";
import { COLOR_CHANNELS } from "../scene-backend.ts";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import { TransparentInstanceOrder } from "./transparent-instance-order.ts";

const INSTANCES = 16;
const SPACING_LDU = 40;
const EYE_DISTANCE_LDU = 1_000;
const WINDOW_CALLS = 64;
const WARM_WINDOWS = 80;
const MEASURED_WINDOWS = 8;
const UPLOADS_PER_CALL = 2;
const SAME_AS_AN_EMPTY_WINDOW = { young: 0, old: 0, collections: 0 };

function eyeAt(z: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(40, 1, 10, 10_000);
  camera.position.set(0, EYE_DISTANCE_LDU / 4, z);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

it("orders a transparent batch back to front with no more young or old allocation per window than an empty window, with inlining off, as the camera moves to the other side and back on every call", () => {
  const sourceMatrices = new Float32Array(INSTANCES * MATRIX4_FLOATS);
  const matrix = new Matrix4();
  for (let item = 0; item < INSTANCES; item++) {
    const z = (item - INSTANCES / 2) * SPACING_LDU;
    sourceMatrices.set(matrix.makeTranslation(0, 0, z).elements, item * MATRIX4_FLOATS);
  }
  const order = new TransparentInstanceOrder(INSTANCES, true);
  order.bind(
    sourceMatrices,
    new Float32Array(INSTANCES * COLOR_CHANNELS).fill(0.5),
    new Uint32Array(INSTANCES),
    0,
    INSTANCES,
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
  const reorderBothWays = (): void => {
    order.order(front, mesh);
    order.order(behind, mesh);
  };
  const windows = allocationWindows(reorderBothWays, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });
  const uploadsBefore = order.matrices.version;
  reorderBothWays();

  expect({
    uploadsPerCall: order.matrices.version - uploadsBefore,
    windows,
  }).toEqual({
    uploadsPerCall: UPLOADS_PER_CALL,
    windows: Array.from({ length: MEASURED_WINDOWS }, () => SAME_AS_AN_EMPTY_WINDOW),
  });
}, 120_000);
