import {
  BoxGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
} from "three/webgpu";
import { expect, it } from "vitest";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import { TransparentInstanceOrder } from "./transparent-instance-order.ts";

const TRANSLATION_X = 12;
const TRANSLATION_Z = 14;
const PLACES: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [100, -30],
  [100, 30],
  [300, 0],
];
const PLACE_COLOR_INDICES = [1, 4, 7, 10];
const EYE_X = 1_000;
const EYE_SIDE_Z = 500;

function eye(x: number, y: number, z: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(40, 1, 10, 10_000);
  camera.position.set(x, y, z);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

function row() {
  const sourceMatrices = new Float32Array(PLACES.length * MATRIX4_FLOATS);
  const sourceColorIndices = Uint32Array.from(PLACE_COLOR_INDICES);
  const matrix = new Matrix4();
  PLACES.forEach(([x, z], item) => {
    sourceMatrices.set(matrix.makeTranslation(x, 0, z).elements, item * MATRIX4_FLOATS);
  });
  const order = new TransparentInstanceOrder(PLACES.length);
  order.bind(sourceMatrices, sourceColorIndices, 0, PLACES.length);
  const { matrices, colorIndices } = order;
  const geometry = new BoxGeometry(20, 24, 20);
  geometry.computeBoundingSphere();
  const material = new MeshStandardNodeMaterial({ transparent: true, opacity: 0.5 });
  const mesh = new InstancedMesh(geometry, material, PLACES.length);
  mesh.instanceMatrix = matrices;
  mesh.updateMatrixWorld();
  const uploaded = () => ({
    versions: [matrices.version, colorIndices.version],
    slots: PLACES.map((_, slot) => [
      matrices.array[slot * MATRIX4_FLOATS + TRANSLATION_X],
      matrices.array[slot * MATRIX4_FLOATS + TRANSLATION_Z],
      colorIndices.array[slot],
    ]),
  });
  return { mesh, order, uploaded };
}

it("re-uploads a transparent batch when the camera's move changes its back-to-front order, and not when the camera moves without changing it", () => {
  const { mesh, order, uploaded } = row();

  order.order(eye(EYE_X, 0, -EYE_SIDE_Z), mesh);
  const first = uploaded();
  order.order(eye(EYE_X, 0, EYE_SIDE_Z), mesh);
  const swapped = uploaded();
  order.order(eye(EYE_X, 50, EYE_SIDE_Z), mesh);
  const raised = uploaded();

  expect({ first, swapped, raised }).toEqual({
    first: {
      versions: [2, 2],
      slots: [
        [0, 0, 1],
        [100, 30, 7],
        [100, -30, 4],
        [300, 0, 10],
      ],
    },
    swapped: {
      versions: [3, 3],
      slots: [
        [0, 0, 1],
        [100, -30, 4],
        [100, 30, 7],
        [300, 0, 10],
      ],
    },
    raised: {
      versions: [3, 3],
      slots: [
        [0, 0, 1],
        [100, -30, 4],
        [100, 30, 7],
        [300, 0, 10],
      ],
    },
  });
});
