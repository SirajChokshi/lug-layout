import { CAMERA_FOV_DEGREES } from "@brr/render/scene-backend";

const HALF_FOV_TANGENT = Math.tan((CAMERA_FOV_DEGREES * Math.PI) / 360);
const STEEPEST_ORBIT_PITCH = 1.5;

export interface CameraView {
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly distance: number;
  readonly yaw: number;
  readonly pitch: number;
}

export interface CanvasBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ScreenPoint {
  readonly sx: number;
  readonly sy: number;
}

export type ScreenProjection = (x: number, y: number, z: number) => ScreenPoint;

export function screenProjection(view: CameraView, canvas: CanvasBox): ScreenProjection {
  const cosPitch = Math.cos(view.pitch);
  const sinPitch = Math.sin(view.pitch);
  const cosYaw = Math.cos(view.yaw);
  const sinYaw = Math.sin(view.yaw);
  const inPlan = view.pitch > STEEPEST_ORBIT_PITCH;
  const focalPx = canvas.height / 2 / HALF_FOV_TANGENT;
  return (x, y, z) => {
    const dx = x - view.targetX;
    const dy = y - view.targetY;
    const dz = z - view.targetZ;
    const towardEye = cosPitch * cosYaw * dx + sinPitch * dy + cosPitch * sinYaw * dz;
    const across = sinYaw * dx - cosYaw * dz;
    const up = cosPitch * dy - sinPitch * (cosYaw * dx + sinYaw * dz);
    const pxPerLdu = focalPx / (inPlan ? view.distance : view.distance - towardEye);
    return {
      sx: canvas.x + canvas.width / 2 + across * pxPerLdu,
      sy: canvas.y + canvas.height / 2 - up * pxPerLdu,
    };
  };
}
