import type { Vec3 } from "@brr/schema/bundle";

export interface LocalBox {
  readonly min: Vec3;
  readonly max: Vec3;
}

export const BOX_FLOATS = 6;

export function writeLocalBox({ min, max }: LocalBox, out: Float64Array): void {
  out[0] = min[0];
  out[1] = min[1];
  out[2] = min[2];
  out[3] = max[0];
  out[4] = max[1];
  out[5] = max[2];
}
