import { isLatticePose, isPlacementPose } from "./lattice.ts";
import { QUARTER_TURN_16, pose16, type Pose16 } from "./pose16.ts";
import { isRot90, type Rot90 } from "./rot90.ts";
import { PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS } from "./units.ts";
import {
  ZETA16_COEFFICIENT_COUNT,
  addZeta16,
  normalizeHeading16,
  rotateZeta16,
  zeta16,
  zeta16Equals,
  type Zeta16,
} from "./zeta16.ts";

const QUARTER_TURNS = 4;
const REAL_POWER = 0;
const IMAGINARY_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const LDU_SCALE = BigInt(SIXTEENTHS_PER_LDU);
const STUD_SCALE = BigInt(STUD_SIXTEENTHS);

export interface ExactPose {
  readonly heading: number;
  readonly position: Zeta16;
  readonly height: number;
}

export interface LatticePlacementPose {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: Rot90;
}

export interface LaidPose {
  readonly placement: Pose16;
  readonly yPlates: number;
}

export function exactPose(position: Zeta16, heading: number, height: number): ExactPose {
  if (!Number.isSafeInteger(height)) {
    throw new RangeError(`height ${height} is not a whole number of sixteenths of an LDU`);
  }
  return { position, heading: normalizeHeading16(heading), height: height + 0 };
}

export function headingOfQuarterTurns(rot: number): number {
  return normalizeHeading16(-QUARTER_TURN_16 * rot);
}

function quarterTurnsOfHeading(heading: number): Rot90 | null {
  const steps = normalizeHeading16(heading);
  if (steps % QUARTER_TURN_16 !== 0) return null;
  const rot = (QUARTER_TURNS - steps / QUARTER_TURN_16) % QUARTER_TURNS;
  return isRot90(rot) ? rot : null;
}

function wholePlates(height: number): number | null {
  if (height % PLATE_SIXTEENTHS !== 0) return null;
  return height / PLATE_SIXTEENTHS + 0;
}

export function latticeExactPose(pose: LatticePlacementPose): ExactPose {
  if (!isLatticePose(pose.x, pose.z, pose.yPlates) || !isRot90(pose.rot)) {
    throw new RangeError(
      `(${pose.x}, ${pose.z}) at ${pose.yPlates} plates, turned ${pose.rot}, is not a lattice pose`,
    );
  }
  const position = Array.from({ length: ZETA16_COEFFICIENT_COUNT }, () => 0n);
  position[REAL_POWER] = BigInt(pose.x) * LDU_SCALE;
  position[IMAGINARY_POWER] = BigInt(pose.z) * LDU_SCALE;
  return exactPose(
    zeta16(position),
    headingOfQuarterTurns(pose.rot),
    pose.yPlates * PLATE_SIXTEENTHS,
  );
}

export function exactPoseLattice(pose: ExactPose): LatticePlacementPose | null {
  const rot = quarterTurnsOfHeading(pose.heading);
  const yPlates = wholePlates(pose.height);
  if (rot === null || yPlates === null) return null;
  const offAxis = pose.position.some(
    (coefficient, power) => power !== REAL_POWER && power !== IMAGINARY_POWER && coefficient !== 0n,
  );
  const real = pose.position[REAL_POWER] ?? 0n;
  const imaginary = pose.position[IMAGINARY_POWER] ?? 0n;
  if (offAxis || real % LDU_SCALE !== 0n || imaginary % LDU_SCALE !== 0n) return null;
  const x = Number(real / LDU_SCALE);
  const z = Number(imaginary / LDU_SCALE);
  return isLatticePose(x, z, yPlates) ? { x, z, yPlates, rot } : null;
}

export function admitsPlacementPose(pose: ExactPose): boolean {
  const lattice = exactPoseLattice(pose);
  return lattice !== null && isPlacementPose(lattice.x, lattice.z, lattice.yPlates, lattice.rot);
}

export function laidExactPose(laid: LaidPose): ExactPose {
  if (!isLatticePose(0, 0, laid.yPlates)) {
    throw new RangeError(`${laid.yPlates} plates is not a lattice height`);
  }
  return exactPose(
    zeta16(laid.placement.position.map((coefficient) => coefficient * STUD_SCALE)),
    laid.placement.heading,
    laid.yPlates * PLATE_SIXTEENTHS,
  );
}

export function exactPoseLaid(pose: ExactPose): LaidPose | null {
  const yPlates = wholePlates(pose.height);
  if (yPlates === null || !isLatticePose(0, 0, yPlates)) return null;
  if (pose.position.some((coefficient) => coefficient % STUD_SCALE !== 0n)) return null;
  return {
    placement: pose16(
      zeta16(pose.position.map((coefficient) => coefficient / STUD_SCALE)),
      pose.heading,
    ),
    yPlates,
  };
}

export function composeExactPose(frame: ExactPose, local: ExactPose): ExactPose {
  return exactPose(
    addZeta16(frame.position, rotateZeta16(local.position, frame.heading)),
    frame.heading + local.heading,
    frame.height + local.height,
  );
}

export function exactPoseEquals(a: ExactPose, b: ExactPose): boolean {
  return (
    normalizeHeading16(a.heading) === normalizeHeading16(b.heading) &&
    a.height === b.height &&
    zeta16Equals(a.position, b.position)
  );
}
