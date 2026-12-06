import { float, fract, screenCoordinate, step } from "three/tsl";
import type { Node } from "three/webgpu";

export const HATCH_PERIOD_PX = 8;
const HATCH_OFF_SHARE = 0.5;
export const HATCHED = 1;
export const SOLID = 0;

export function hatchKept(hatch: Node<"float">): Node<"float"> {
  const along = fract(screenCoordinate.x.add(screenCoordinate.y).div(HATCH_PERIOD_PX));
  return float(1).sub(hatch.mul(step(HATCH_OFF_SHARE, along)));
}
