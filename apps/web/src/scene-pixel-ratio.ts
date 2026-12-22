const COARSE_POINTER_QUERY = "(pointer: coarse)";
const COARSE_POINTER_MAX_PIXEL_RATIO = 2;

export function scenePixelRatio(): number {
  const ratio = window.devicePixelRatio;
  if (!window.matchMedia(COARSE_POINTER_QUERY).matches) return ratio;
  return Math.min(ratio, COARSE_POINTER_MAX_PIXEL_RATIO);
}
