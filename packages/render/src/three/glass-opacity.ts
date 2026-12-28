import { diffuseColor, dot, float, materialOpacity, mix, pow, saturate, vec3 } from "three/tsl";
import type { Node } from "three/webgpu";

const DISPLAY_GAMMA = 2.2;

export function glassOpacity(scale: number): Node<"float"> {
  const displayAlpha = materialOpacity.div(scale);
  const black = float(1).sub(pow(float(1).sub(displayAlpha), DISPLAY_GAMMA));
  const white = pow(displayAlpha, DISPLAY_GAMMA);
  const shown = pow(saturate(diffuseColor.rgb), vec3(1 / DISPLAY_GAMMA));
  return mix(black, white, dot(shown, vec3(1 / 3))).mul(scale);
}
