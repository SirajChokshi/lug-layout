import {
  BoxGeometry,
  InstancedMesh,
  Matrix4,
  OrthographicCamera,
  Sphere,
  Vector3,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
} from "three/webgpu";
import { expect, it } from "vitest";
import { COLOR_CHANNELS } from "../scene-backend.ts";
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
  const sourceColors = new Float32Array(PLACES.length * COLOR_CHANNELS);
  const sourceColorIndices = Uint32Array.from(PLACE_COLOR_INDICES);
  const matrix = new Matrix4();
  PLACES.forEach(([x, z], item) => {
    sourceMatrices.set(matrix.makeTranslation(x, 0, z).elements, item * MATRIX4_FLOATS);
    sourceColors.fill(item / PLACES.length, item * COLOR_CHANNELS, (item + 1) * COLOR_CHANNELS);
  });
  const order = new TransparentInstanceOrder(PLACES.length, true);
  order.bind(sourceMatrices, sourceColors, sourceColorIndices, 0, PLACES.length);
  const { matrices, colors, colorIndices } = order;
  if (!colors) throw new Error("a coloured batch draws its own colours");
  const geometry = new BoxGeometry(20, 24, 20);
  geometry.computeBoundingSphere();
  const material = new MeshStandardNodeMaterial({ transparent: true, opacity: 0.5 });
  const mesh = new InstancedMesh(geometry, material, PLACES.length);
  mesh.instanceMatrix = matrices;
  mesh.instanceColor = colors;
  mesh.updateMatrixWorld();
  const uploaded = () => ({
    versions: [matrices.version, colors.version, colorIndices.version],
    slots: PLACES.map((_, slot) => [
      matrices.array[slot * MATRIX4_FLOATS + TRANSLATION_X],
      matrices.array[slot * MATRIX4_FLOATS + TRANSLATION_Z],
      colors.array[slot * COLOR_CHANNELS],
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
      versions: [2, 2, 2],
      slots: [
        [0, 0, 0, 1],
        [100, 30, 0.5, 7],
        [100, -30, 0.25, 4],
        [300, 0, 0.75, 10],
      ],
    },
    swapped: {
      versions: [3, 3, 3],
      slots: [
        [0, 0, 0, 1],
        [100, -30, 0.25, 4],
        [100, 30, 0.5, 7],
        [300, 0, 0.75, 10],
      ],
    },
    raised: {
      versions: [3, 3, 3],
      slots: [
        [0, 0, 0, 1],
        [100, -30, 0.25, 4],
        [100, 30, 0.5, 7],
        [300, 0, 0.75, 10],
      ],
    },
  });
});

it("keeps transparent instances back to front as the camera moves after their instances, render origin, geometry or count change", () => {
  const camera = new OrthographicCamera(-100, 100, 100, -100, 1, 1000);
  const look = (height: number): void => {
    camera.position.set(0, height, 500);
    camera.lookAt(0, height, 0);
    camera.updateMatrixWorld();
  };
  const source = new Float32Array(4 * MATRIX4_FLOATS);
  const matrix = new Matrix4();
  const write = (item: number, z: number, turned = false): void => {
    matrix.makeRotationY(turned ? Math.PI : 0);
    matrix.setPosition(0, 0, z);
    source.set(matrix.elements, (item + 1) * MATRIX4_FLOATS);
  };
  write(0, -20);
  write(1, 20);
  write(2, 0, true);
  const indices = Uint32Array.from([99, 1, 2, 3]);
  const order = new TransparentInstanceOrder(3, false);
  order.bind(source, undefined, indices, 1, 3);
  const geometry = new BoxGeometry(20, 20, 20);
  geometry.computeBoundingSphere();
  const mesh = new InstancedMesh(
    geometry,
    new MeshStandardNodeMaterial({ transparent: true, opacity: 0.5 }),
    3,
  );
  mesh.updateMatrixWorld();
  let height = 0;
  const drawn = (): number[] => {
    look((height += 1));
    order.order(camera, mesh);
    return Array.from(order.colorIndices.array.subarray(0, mesh.count));
  };

  expect(drawn()).toEqual([1, 3, 2]);
  expect(drawn()).toEqual([1, 3, 2]);

  write(0, 40);
  order.bind(source, undefined, indices, 1, 3);
  expect(drawn()).toEqual([3, 2, 1]);

  mesh.matrixWorld.makeRotationY(Math.PI);
  expect(drawn()).toEqual([1, 2, 3]);

  const shifted = geometry.clone();
  shifted.boundingSphere = new Sphere(new Vector3(0, 0, -100), 40);
  mesh.geometry = shifted;
  expect(drawn()).toEqual([3, 1, 2]);

  mesh.count = 2;
  expect(drawn()).toEqual([1, 2]);
  mesh.count = 3;
  expect(drawn()).toEqual([3, 1, 2]);

  mesh.matrixWorld.identity();
  expect(drawn()).toEqual([2, 1, 3]);
});
