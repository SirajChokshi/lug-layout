import { allocationWindows } from "@brr/config/allocation";
import {
  BoxGeometry,
  Matrix4,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  type Mesh,
} from "three/webgpu";
import { expect, it } from "vitest";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import { JoinedGlass } from "./joined-glass.ts";
import { RowShapes } from "./merged-rows.ts";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import { TransparentInstanceOrder } from "./transparent-instance-order.ts";

const INSTANCES = 16;
const SPACING_LDU = 40;
const EYE_DISTANCE_LDU = 1_000;
const WINDOW_CALLS = 64;
const WARM_WINDOWS = 80;
const MEASURED_WINDOWS = 8;
const UPLOADS_PER_CALL = 2;
const SAME_AS_AN_EMPTY_WINDOW = { young: 0, old: 0, collections: 0 };

const material = new MeshStandardNodeMaterial({ transparent: true, opacity: 0.5 });

function rowOf(geometry: BoxGeometry, firstZ: number): ColorIndexedMesh {
  const matrices = new Float32Array(INSTANCES * MATRIX4_FLOATS);
  const matrix = new Matrix4();
  for (let item = 0; item < INSTANCES; item++) {
    matrix.makeTranslation(0, 0, firstZ + item * 2 * SPACING_LDU);
    matrices.set(matrix.elements, item * MATRIX4_FLOATS);
  }
  const order = new TransparentInstanceOrder(INSTANCES, false);
  order.bind(matrices, undefined, new Uint32Array(INSTANCES), 0, INSTANCES);
  const row = new ColorIndexedMesh(geometry, material, INSTANCES, order.colorIndices);
  row.transparentOrder = order;
  return row;
}

function eyeAt(z: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(40, 1, 10, 100_000);
  camera.position.set(0, EYE_DISTANCE_LDU / 4, z);
  camera.updateMatrixWorld();
  return camera;
}

function uploads(drawn: Mesh): number {
  return drawn.geometry.index?.version ?? 0;
}

it("orders joined glass of two kinds back to front with no more young or old allocation per window than an empty window, with inlining off, as the camera moves to the other side and back on every call", () => {
  const rows = [
    rowOf(new BoxGeometry(20, 24, 20), 0),
    rowOf(new BoxGeometry(40, 24, 10), SPACING_LDU),
  ];
  const { mesh } = new JoinedGlass(rows, new RowShapes(), () => material, 0);
  const front = eyeAt(-EYE_DISTANCE_LDU);
  const behind = eyeAt(2 * INSTANCES * SPACING_LDU + EYE_DISTANCE_LDU);
  const look = (camera: PerspectiveCamera): void => {
    mesh.sortFor(camera);
  };
  const reorderBothWays = (): void => {
    look(front);
    look(behind);
  };
  const windows = allocationWindows(reorderBothWays, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });
  const uploadsBefore = uploads(mesh);
  reorderBothWays();

  expect({ uploadsPerCall: uploads(mesh) - uploadsBefore, windows }).toEqual({
    uploadsPerCall: UPLOADS_PER_CALL,
    windows: Array.from({ length: MEASURED_WINDOWS }, () => SAME_AS_AN_EMPTY_WINDOW),
  });
}, 120_000);
