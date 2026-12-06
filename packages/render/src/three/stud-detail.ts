import type { Node } from "three/webgpu";
import { abs, dot, float, length, max, min, normalize, smoothstep } from "three/tsl";

export const STUD_PITCH_LDU = 20;
export const STUD_FLAT_PITCH_PX = 3.5;
export const STUD_FULL_PITCH_PX = 7;
const ROW_PITCH_ALLOWANCE = 2;

export function studDetailAtPitch(pitchPx: Node<"float">, facing: Node<"float">): Node<"float"> {
  const rowPitchPx = pitchPx.mul(min(float(1), facing.mul(ROW_PITCH_ALLOWANCE)));
  return smoothstep(STUD_FLAT_PITCH_PX, STUD_FULL_PITCH_PX, rowPitchPx);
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
