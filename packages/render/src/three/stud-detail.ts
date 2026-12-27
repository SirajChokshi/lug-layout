import type { Node } from "three/webgpu";
import { abs, dot, float, length, max, min, normalize, smoothstep, sqrt } from "three/tsl";

export const STUD_PITCH_LDU = 20;
export const STUD_FLAT_PITCH_PX = 3.5;
const STUD_FULL_PITCH_PX = 7;
const ROW_PITCH_ALLOWANCE = 2;
const STUD_HEIGHT_LDU = 4;
const STUD_HEIGHT_ALLOWANCE = 1.5;

export function studDetailAtPitch(pitchPx: Node<"float">, facing: Node<"float">): Node<"float"> {
  const rowPitchPx = pitchPx.mul(min(float(1), facing.mul(ROW_PITCH_ALLOWANCE)));
  const upright = sqrt(max(float(0), float(1).sub(facing.mul(facing))));
  const heightPx = pitchPx.mul(STUD_HEIGHT_LDU / STUD_PITCH_LDU).mul(upright);
  return smoothstep(
    STUD_FLAT_PITCH_PX,
    STUD_FULL_PITCH_PX,
    max(rowPitchPx, heightPx.mul(STUD_HEIGHT_ALLOWANCE)),
  );
}

export function studFacing(viewPosition: Node<"vec3">, axisView: Node<"vec3">): Node<"float"> {
  return abs(dot(normalize(viewPosition), axisView));
}

export function studPitchPxAt(
  studPitchPxAtUnitDistance: Node<"float">,
  viewPosition: Node<"vec3">,
): Node<"float"> {
  return studPitchPxAtUnitDistance.div(max(length(viewPosition), float(1)));
}

export function studDetailAt(
  studPitchPxAtUnitDistance: Node<"float">,
  viewPosition: Node<"vec3">,
  axisView: Node<"vec3">,
): Node<"float"> {
  return studDetailAtPitch(
    studPitchPxAt(studPitchPxAtUnitDistance, viewPosition),
    studFacing(viewPosition, axisView),
  );
}
