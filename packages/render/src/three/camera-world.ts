import {
  Matrix4,
  Quaternion,
  Vector3,
  type EulerTuple,
  type OrthographicCamera,
  type PerspectiveCamera,
} from "three/webgpu";

type AimedCamera = PerspectiveCamera | OrthographicCamera;

const MATRIX_FLOATS = 16;
const QUATERNION_FLOATS = 4;
const QUATERNION_X = 0;
const QUATERNION_Y = 1;
const QUATERNION_Z = 2;
const QUATERNION_W = 3;
const EULER_X = 0;
const EULER_Y = 1;
const EULER_Z = 2;
const EULER_POLE = 0.9999999;
const SINE_MIN = -1;
const SINE_MAX = 1;

function writeQuaternionOfRotation(te: Float64Array, out: Float64Array): void {
  const m11 = te[0] ?? 0;
  const m12 = te[4] ?? 0;
  const m13 = te[8] ?? 0;
  const m21 = te[1] ?? 0;
  const m22 = te[5] ?? 0;
  const m23 = te[9] ?? 0;
  const m31 = te[2] ?? 0;
  const m32 = te[6] ?? 0;
  const m33 = te[10] ?? 0;
  const trace = m11 + m22 + m33;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    out[QUATERNION_W] = 0.25 / s;
    out[QUATERNION_X] = (m32 - m23) * s;
    out[QUATERNION_Y] = (m13 - m31) * s;
    out[QUATERNION_Z] = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
    out[QUATERNION_W] = (m32 - m23) / s;
    out[QUATERNION_X] = 0.25 * s;
    out[QUATERNION_Y] = (m12 + m21) / s;
    out[QUATERNION_Z] = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
    out[QUATERNION_W] = (m13 - m31) / s;
    out[QUATERNION_X] = (m12 + m21) / s;
    out[QUATERNION_Y] = 0.25 * s;
    out[QUATERNION_Z] = (m23 + m32) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
    out[QUATERNION_W] = (m21 - m12) / s;
    out[QUATERNION_X] = (m13 + m31) / s;
    out[QUATERNION_Y] = (m23 + m32) / s;
    out[QUATERNION_Z] = 0.25 * s;
  }
}

function writeEulerXyzOfRotation(te: ReadonlyArray<number>, out: EulerTuple): void {
  const m11 = te[0] ?? 0;
  const m12 = te[4] ?? 0;
  const m13 = te[8] ?? 0;
  const m22 = te[5] ?? 0;
  const m23 = te[9] ?? 0;
  const m32 = te[6] ?? 0;
  const m33 = te[10] ?? 0;
  out[EULER_Y] = Math.asin(Math.max(SINE_MIN, Math.min(SINE_MAX, m13)));
  if (Math.abs(m13) < EULER_POLE) {
    out[EULER_X] = Math.atan2(-m23, m33);
    out[EULER_Z] = Math.atan2(-m12, m11);
  } else {
    out[EULER_X] = Math.atan2(m32, m22);
    out[EULER_Z] = 0;
  }
}

export class CameraWorld {
  private readonly rotation = new Float64Array(MATRIX_FLOATS);
  private readonly quaternion = new Float64Array(QUATERNION_FLOATS);
  private readonly euler: EulerTuple = [0, 0, 0];
  private readonly rotationOfQuaternion = new Matrix4();
  private readonly unscaled = new Float64Array(MATRIX_FLOATS);
  private readonly unscaledQuaternion = new Float64Array(QUATERNION_FLOATS);
  private readonly decomposedPosition = new Vector3();
  private readonly decomposedQuaternion = new Quaternion();
  private readonly unitScale = new Vector3(1, 1, 1);
  private writing = false;

  constructor(cameras: ReadonlyArray<AimedCamera>) {
    for (const camera of cameras) this.keepRotationInSync(camera);
  }

  write(camera: AimedCamera, rotation: Matrix4): void {
    if (!this.writable(camera)) {
      camera.quaternion.setFromRotationMatrix(rotation);
      camera.updateMatrixWorld();
      return;
    }
    const elements = rotation.elements;
    const copied = this.rotation;
    for (let i = 0; i < MATRIX_FLOATS; i++) copied[i] = elements[i] ?? 0;
    writeQuaternionOfRotation(copied, this.quaternion);
    this.writing = true;
    camera.quaternion.fromArray(this.quaternion);
    writeEulerXyzOfRotation(
      this.rotationOfQuaternion.makeRotationFromQuaternion(camera.quaternion).elements,
      this.euler,
    );
    camera.rotation.fromArray(this.euler);
    this.writing = false;
    camera.updateMatrix();
    camera.matrixWorld.copy(camera.matrix);
    camera.matrixWorldNeedsUpdate = false;
    this.invertWithoutScale(camera);
  }

  private writable(camera: AimedCamera): boolean {
    return (
      camera.rotation.order === "XYZ" &&
      camera.matrixAutoUpdate &&
      camera.matrixWorldAutoUpdate &&
      camera.parent === null &&
      camera.children.length === 0 &&
      camera.pivot === null
    );
  }

  private keepRotationInSync(camera: AimedCamera): void {
    const { quaternion, rotation } = camera;
    quaternion._onChange(() => {
      if (!this.writing) rotation.setFromQuaternion(quaternion, undefined, false);
    });
    rotation._onChange(() => {
      if (!this.writing) quaternion.setFromEuler(rotation, false);
    });
  }

  private invertWithoutScale(camera: AimedCamera): void {
    const te = camera.matrixWorld.elements;
    const n11 = te[0] ?? 0;
    const n12 = te[4] ?? 0;
    const n13 = te[8] ?? 0;
    const n21 = te[1] ?? 0;
    const n22 = te[5] ?? 0;
    const n23 = te[9] ?? 0;
    const n31 = te[2] ?? 0;
    const n32 = te[6] ?? 0;
    const n33 = te[10] ?? 0;
    const det =
      n11 * (n22 * n33 - n23 * n32) - n12 * (n21 * n33 - n23 * n31) + n13 * (n21 * n32 - n22 * n31);
    if (det === 0) {
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      return;
    }
    let sx = Math.sqrt(n11 * n11 + n21 * n21 + n31 * n31);
    const sy = Math.sqrt(n12 * n12 + n22 * n22 + n32 * n32);
    const sz = Math.sqrt(n13 * n13 + n23 * n23 + n33 * n33);
    if (det < 0) sx = -sx;
    if (sx === 1 && sy === 1 && sz === 1) {
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      return;
    }
    const unscaled = this.unscaled;
    for (let i = 0; i < MATRIX_FLOATS; i++) unscaled[i] = te[i] ?? 0;
    const invSX = 1 / sx;
    const invSY = 1 / sy;
    const invSZ = 1 / sz;
    unscaled[0] = n11 * invSX;
    unscaled[1] = n21 * invSX;
    unscaled[2] = n31 * invSX;
    unscaled[4] = n12 * invSY;
    unscaled[5] = n22 * invSY;
    unscaled[6] = n32 * invSY;
    unscaled[8] = n13 * invSZ;
    unscaled[9] = n23 * invSZ;
    unscaled[10] = n33 * invSZ;
    writeQuaternionOfRotation(unscaled, this.unscaledQuaternion);
    const position = this.decomposedPosition;
    position.x = te[12] ?? 0;
    position.y = te[13] ?? 0;
    position.z = te[14] ?? 0;
    camera.matrixWorldInverse
      .compose(
        position,
        this.decomposedQuaternion.fromArray(this.unscaledQuaternion),
        this.unitScale,
      )
      .invert();
  }
}
