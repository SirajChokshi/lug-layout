const coarsePointer = window.matchMedia("(pointer: coarse)");
const COARSE_POINTER_MAX_PIXEL_RATIO = 2;

export function scenePixelRatio(): number {
  const ratio = window.devicePixelRatio;
  if (!coarsePointer.matches) return ratio;
  return Math.min(ratio, COARSE_POINTER_MAX_PIXEL_RATIO);
}
