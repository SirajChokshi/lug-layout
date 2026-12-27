import { diffuseColor, dot, float, mix, pow, saturate, vec3 } from "three/tsl";
import type { Node } from "three/webgpu";

const DISPLAY_GAMMA = 2.2;

export interface LinearOpacities {
  readonly black: number;
  readonly white: number;
}

export function linearOpacities(displayAlpha: number): LinearOpacities {
  return {
    black: 1 - (1 - displayAlpha) ** DISPLAY_GAMMA,
    white: displayAlpha ** DISPLAY_GAMMA,
  };
}

export function glassOpacity(displayAlpha: number): Node<"float"> {
  const { black, white } = linearOpacities(displayAlpha);
  const shown = pow(saturate(diffuseColor.rgb), vec3(1 / DISPLAY_GAMMA));
  return mix(float(black), float(white), dot(shown, vec3(1 / 3)));
}
