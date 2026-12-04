import type { Matrix4, Vector3 } from "three/webgpu";

const PARALLEL_UP_NUDGE = 0.0001;

export function writeLookRotation(eye: Vector3, target: Vector3, up: Vector3, out: Matrix4): void {
  let zX = eye.x - target.x;
  let zY = eye.y - target.y;
  let zZ = eye.z - target.z;
  if (zX * zX + zY * zY + zZ * zZ === 0) zZ = 1;
  let zScale = 1 / (Math.sqrt(zX * zX + zY * zY + zZ * zZ) || 1);
  zX *= zScale;
  zY *= zScale;
  zZ *= zScale;
  let xX = up.y * zZ - up.z * zY;
  let xY = up.z * zX - up.x * zZ;
  let xZ = up.x * zY - up.y * zX;
  if (xX * xX + xY * xY + xZ * xZ === 0) {
    if (Math.abs(up.z) === 1) zX += PARALLEL_UP_NUDGE;
    else zZ += PARALLEL_UP_NUDGE;
    zScale = 1 / (Math.sqrt(zX * zX + zY * zY + zZ * zZ) || 1);
    zX *= zScale;
    zY *= zScale;
    zZ *= zScale;
    xX = up.y * zZ - up.z * zY;
    xY = up.z * zX - up.x * zZ;
    xZ = up.x * zY - up.y * zX;
  }
  const xScale = 1 / (Math.sqrt(xX * xX + xY * xY + xZ * xZ) || 1);
  xX *= xScale;
  xY *= xScale;
  xZ *= xScale;
  const te = out.elements;
  te[0] = xX;
  te[4] = zY * xZ - zZ * xY;
  te[8] = zX;
  te[1] = xY;
  te[5] = zZ * xX - zX * xZ;
  te[9] = zY;
  te[2] = xZ;
  te[6] = zX * xY - zY * xX;
  te[10] = zZ;
}
