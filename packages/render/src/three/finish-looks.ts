import { PALETTE_FINISHES, type PaletteFinish } from "../scene-backend.ts";

export interface FinishLook {
  readonly metalness: number;
  readonly roughness: number | null;
  readonly clearcoat: boolean;
}

export const FINISH_LOOKS: Readonly<Record<PaletteFinish, FinishLook>> = {
  plastic: { metalness: 0, roughness: null, clearcoat: true },
  chrome: { metalness: 1, roughness: 0.15, clearcoat: false },
  metal: { metalness: 1, roughness: 0.35, clearcoat: false },
  matteMetallic: { metalness: 1, roughness: 0.35, clearcoat: false },
  pearlescent: { metalness: 0.3, roughness: null, clearcoat: true },
  rubber: { metalness: 0, roughness: 0.8, clearcoat: false },
};

export function finishLookAt(index: number): FinishLook {
  return FINISH_LOOKS[PALETTE_FINISHES[index] ?? "plastic"];
}
