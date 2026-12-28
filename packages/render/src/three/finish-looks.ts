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
const METALLIC_LOOK_DECISION =
  "look decision (Dec 27), pending owner review: a brick's top is as bright as plastic of the same colour and its sides about a third as bright as its top, where metalness 1 left them near black";
const METALLIC_METALNESS = 0.65;
const METALLIC_ENVIRONMENT_INTENSITY = 2.4;

const METAL: FinishLook = {
  metalness: METALLIC_METALNESS,
  roughness: 0.35,
  clearcoat: false,
  environmentIntensity: METALLIC_ENVIRONMENT_INTENSITY,
  decision: METALLIC_LOOK_DECISION,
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
    metalness: METALLIC_METALNESS,
    roughness: 0.15,
    clearcoat: false,
    environmentIntensity: METALLIC_ENVIRONMENT_INTENSITY,
    decision: METALLIC_LOOK_DECISION,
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
