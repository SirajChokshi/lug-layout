import { Color, type Node } from "three/webgpu";
import { dot, float, mix, sqrt, vec3 } from "three/tsl";

const TINTED = 1;
const TINT_SHADE_FLOOR = 0.6;
const LUMINANCE = [0.2126, 0.7152, 0.0722] as const;
const RGB = 3;

const scratch = new Color();

export function writeTint(tint: number | null, out: Float32Array, at: number): void {
  if (tint === null) {
    out.fill(0, at, at + RGB + 1);
    return;
  }
  scratch.setHex(tint);
  out[at] = scratch.r;
  out[at + 1] = scratch.g;
  out[at + 2] = scratch.b;
  out[at + RGB] = TINTED;
}

export function tintedNode(fill: Node<"vec3">, tint: Node<"vec4">): Node<"vec3"> {
  const lightness = sqrt(dot(fill, vec3(...LUMINANCE)));
  const shade = mix(float(TINT_SHADE_FLOOR), float(1), lightness);
  return mix(fill, tint.rgb.mul(shade), tint.a);
}

export function tintColor(color: Color, tint: number): void {
  const lightness = Math.sqrt(
    color.r * LUMINANCE[0] + color.g * LUMINANCE[1] + color.b * LUMINANCE[2],
  );
  const shade = TINT_SHADE_FLOOR + (1 - TINT_SHADE_FLOOR) * lightness;
  color.setHex(tint).multiplyScalar(shade);
}
