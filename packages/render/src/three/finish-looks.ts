import { PALETTE_FINISHES, type PaletteFinish } from "../scene-backend.ts";

export interface FinishLook {
  readonly metalness: number;
  readonly roughness: number | null;
  readonly clearcoat: boolean;
  readonly environmentIntensity: number;
  readonly decision: string;
}

const BASE_LOOK = "the plastic look";
const LOOK_DECISION = "look decision (coordinator, Dec 1), pending owner review";
const FABRIC_LOOK_DECISION =
  "look values by #1580's author (Cursor Agent, Dec 9): roughness 1, no clearcoat, for rough uncoated cloth";
const CALIBRATED_LOOK_DECISION =
  "look decision (coordinator, Dec 1), pending owner review; environment intensity is the smallest tenth at which my-finishes.mpd's bricks in this finish are no darker than in the plastic look";

const METAL: FinishLook = {
  metalness: 1,
  roughness: 0.35,
  clearcoat: false,
  environmentIntensity: 3.6,
  decision: CALIBRATED_LOOK_DECISION,
};

export const FINISH_LOOKS: Readonly<Record<PaletteFinish, FinishLook>> = {
  plastic: {
    metalness: 0,
    roughness: null,
    clearcoat: true,
    environmentIntensity: 1,
    decision: BASE_LOOK,
  },
  chrome: {
    metalness: 1,
    roughness: 0.15,
    clearcoat: false,
    environmentIntensity: 3.6,
    decision: CALIBRATED_LOOK_DECISION,
  },
  metal: METAL,
  matteMetallic: METAL,
  pearlescent: {
    metalness: 0.3,
    roughness: null,
    clearcoat: true,
    environmentIntensity: 1,
    decision: LOOK_DECISION,
  },
  rubber: {
    metalness: 0,
    roughness: 0.8,
    clearcoat: false,
    environmentIntensity: 1,
    decision: LOOK_DECISION,
  },
  fabric: {
    metalness: 0,
    roughness: 1,
    clearcoat: false,
    environmentIntensity: 1,
    decision: FABRIC_LOOK_DECISION,
  },
};

export function finishLookAt(index: number): FinishLook {
  return FINISH_LOOKS[PALETTE_FINISHES[index] ?? "plastic"];
}
