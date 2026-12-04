import { Matrix4, OrthographicCamera, PerspectiveCamera, Quaternion, Vector3 } from "three/webgpu";
import { expect, it } from "vitest";
import { CameraWorld } from "./camera-world.ts";
import { writeLookRotation } from "./look-rotation.ts";

type AimedCamera = PerspectiveCamera | OrthographicCamera;

const POSES = 4000;
const SEED = 0x5eed_1364;
const REACH_LDU = 1600;
const EYE_HEIGHT_LDU = 40_000;
const AXIS = new Vector3(0.3, -0.8, 0.52).normalize();
const AXIS_ANGLE = 0.7;

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function cameraLike(camera: AimedCamera): AimedCamera {
  return camera instanceof PerspectiveCamera
    ? new PerspectiveCamera(camera.fov, camera.aspect, camera.near, camera.far)
    : new OrthographicCamera(-1, 1, 1, -1, camera.near, camera.far);
}

function cameraState(camera: AimedCamera): ReadonlyArray<number | string> {
  const { quaternion, rotation } = camera;
  return [
    quaternion.x,
    quaternion.y,
    quaternion.z,
    quaternion.w,
    rotation.x,
    rotation.y,
    rotation.z,
    rotation.order,
    ...camera.matrix.elements,
    ...camera.matrixWorld.elements,
    ...camera.matrixWorldInverse.elements,
  ];
}

function sameBits(a: ReadonlyArray<number | string>, b: ReadonlyArray<number | string>): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

function unitScaleOf(camera: AimedCamera): boolean {
  const scale = new Vector3();
  camera.matrixWorld.decompose(new Vector3(), new Quaternion(), scale);
  return scale.x === 1 && scale.y === 1 && scale.z === 1;
}

it("writes a camera's quaternion, Euler angles, matrix, world matrix and inverse bit for bit as three r187's setFromRotationMatrix and updateMatrixWorld do, for both cameras, at the poses the backend aims them at", () => {
  const random = seeded(SEED);
  const perspective = new PerspectiveCamera(50, 16 / 9, 1, 1_000_000);
  const orthographic = new OrthographicCamera(-1, 1, 1, -1, 1, 1_000_000);
  const world = new CameraWorld([perspective, orthographic]);
  const rotation = new Matrix4();
  const target = new Vector3();
  const unlike: string[] = [];
  const scaleChecks = { unit: 0, other: 0 };
  for (let pose = 0; pose < POSES; pose++) {
    const camera = pose % 2 === 0 ? perspective : orthographic;
    const straightDown = pose % 5 === 0;
    const x = (random() - 0.5) * REACH_LDU;
    const z = (random() - 0.5) * REACH_LDU;
    camera.position.set(
      x,
      straightDown ? EYE_HEIGHT_LDU : random() * REACH_LDU,
      straightDown ? z : z + (random() - 0.5) * REACH_LDU,
    );
    target.set(
      straightDown ? x : (random() - 0.5) * REACH_LDU,
      straightDown ? 0 : random() * 8,
      straightDown ? z : (random() - 0.5) * REACH_LDU,
    );
    writeLookRotation(camera.position, target, camera.up, rotation);
    world.write(camera, rotation);
    const expected = cameraLike(camera);
    expected.position.copy(camera.position);
    expected.quaternion.setFromRotationMatrix(rotation);
    expected.updateMatrixWorld();
    if (unitScaleOf(expected)) scaleChecks.unit++;
    else scaleChecks.other++;
    if (!sameBits(cameraState(camera), cameraState(expected))) unlike.push(`${pose}`);
  }

  expect(unlike).toEqual([]);
  expect(scaleChecks.unit > 0 && scaleChecks.other > 0).toBe(true);
});

it("keeps three's quaternion and Euler sync for every other write to the backend's cameras, and on their clones", () => {
  const camera = new PerspectiveCamera(50, 16 / 9, 1, 1_000_000);
  const world = new CameraWorld([camera]);
  const rotation = new Matrix4();
  camera.position.set(120.5, 900.25, -40.75);
  writeLookRotation(camera.position, new Vector3(3.5, 0, 7.25), camera.up, rotation);
  world.write(camera, rotation);
  const plain = cameraLike(camera);
  const clone = camera.clone();
  const plainOfClone = cameraLike(clone);

  camera.quaternion.setFromAxisAngle(AXIS, AXIS_ANGLE);
  plain.quaternion.setFromAxisAngle(AXIS, AXIS_ANGLE);
  const afterQuaternion = sameBits(cameraState(camera).slice(0, 8), cameraState(plain).slice(0, 8));
  camera.rotation.set(0.25, -1.125, 0.5);
  plain.rotation.set(0.25, -1.125, 0.5);
  const afterRotation = sameBits(cameraState(camera).slice(0, 8), cameraState(plain).slice(0, 8));
  clone.quaternion.setFromAxisAngle(AXIS, AXIS_ANGLE);
  plainOfClone.quaternion.setFromAxisAngle(AXIS, AXIS_ANGLE);
  const cloneSynced = sameBits(
    cameraState(clone).slice(0, 8),
    cameraState(plainOfClone).slice(0, 8),
  );

  expect({ afterQuaternion, afterRotation, cloneSynced }).toEqual({
    afterQuaternion: true,
    afterRotation: true,
    cloneSynced: true,
  });
});
