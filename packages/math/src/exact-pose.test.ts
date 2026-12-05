import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  composeExactPose,
  exactPose,
  exactPoseEquals,
  exactPoseLaid,
  exactPoseLattice,
  laidExactPose,
  latticeExactPose,
  type ExactPose,
  type LatticePlacementPose,
} from "./exact-pose.ts";
import { composePose16, pose16, pose16Equals } from "./pose16.ts";
import { rot90Cos, rot90Sin, type Rot90 } from "./rot90.ts";
import { zeta16 } from "./zeta16.ts";

interface VectorPose {
  readonly heading: number;
  readonly position: ReadonlyArray<string>;
  readonly height: number;
}

interface VectorLaid {
  readonly heading: number;
  readonly position: ReadonlyArray<string>;
  readonly yPlates: number;
}

interface Vectors {
  readonly lattice: ReadonlyArray<{
    readonly lattice: LatticePlacementPose;
    readonly pose: VectorPose;
  }>;
  readonly offLattice: ReadonlyArray<VectorPose>;
  readonly laid: ReadonlyArray<{ readonly laid: VectorLaid; readonly pose: VectorPose }>;
  readonly unlaid: ReadonlyArray<VectorPose>;
  readonly compose: ReadonlyArray<{
    readonly frame: VectorPose;
    readonly local: VectorPose;
    readonly pose: VectorPose;
  }>;
}

const VECTORS = new URL("../../test-fixtures/exact-pose-vectors.json", import.meta.url);
const vectors = JSON.parse(readFileSync(VECTORS, "utf8")) as Vectors;

function coefficients(position: ReadonlyArray<string>) {
  return zeta16(position.map((coefficient) => BigInt(coefficient)));
}

function pose(vector: VectorPose): ExactPose {
  return exactPose(coefficients(vector.position), vector.heading, vector.height);
}

const ROTS: ReadonlyArray<Rot90> = [0, 1, 2, 3];

function latticeComposed(
  frame: LatticePlacementPose,
  local: LatticePlacementPose,
): LatticePlacementPose {
  const cos = rot90Cos(frame.rot);
  const sin = rot90Sin(frame.rot);
  const rot = (frame.rot + local.rot) % 4;
  return {
    x: frame.x + cos * local.x + sin * local.z + 0,
    z: frame.z - sin * local.x + cos * local.z + 0,
    yPlates: frame.yPlates + local.yPlates,
    rot: ROTS[rot] ?? 0,
  };
}

describe("exact poses", () => {
  it("hold every lattice pose of the shared vectors losslessly, both ways", () => {
    for (const { lattice, pose: expected } of vectors.lattice) {
      expect(exactPoseEquals(latticeExactPose(lattice), pose(expected))).toBe(true);
      expect(exactPoseLattice(pose(expected))).toEqual(lattice);
    }
  });

  it("give no lattice pose for a turn, offset or height between the lattice's steps, or beyond its range", () => {
    for (const vector of vectors.offLattice) {
      expect(exactPoseLattice(pose(vector))).toBeNull();
    }
  });

  it("hold every laid track pose of the shared vectors losslessly, both ways", () => {
    for (const { laid, pose: expected } of vectors.laid) {
      const placement = pose16(coefficients(laid.position), laid.heading);
      const exact = laidExactPose({ placement, yPlates: laid.yPlates });
      expect(exactPoseEquals(exact, pose(expected))).toBe(true);
      const back = exactPoseLaid(pose(expected));
      expect(back && pose16Equals(back.placement, placement)).toBe(true);
      expect(back?.yPlates).toBe(laid.yPlates);
    }
    for (const vector of vectors.unlaid) {
      expect(exactPoseLaid(pose(vector))).toBeNull();
    }
  });

  it("compose as the shared vectors say", () => {
    for (const { frame, local, pose: expected } of vectors.compose) {
      expect(exactPoseEquals(composeExactPose(pose(frame), pose(local)), pose(expected))).toBe(
        true,
      );
    }
  });

  it("compose lattice poses as the model lattice turns them, and laid poses as track composes them", () => {
    const steps = [-40, 0, 20, 7];
    const origins = [
      [40, -20],
      [-7, 60],
    ] as const;
    for (const [frameX, frameZ] of origins) {
      for (const rot of ROTS) {
        for (const localRot of ROTS) {
          for (const x of steps) {
            for (const z of steps) {
              const frame: LatticePlacementPose = { x: frameX, z: frameZ, yPlates: 2, rot };
              const local: LatticePlacementPose = { x, z, yPlates: -1, rot: localRot };
              const composed = composeExactPose(latticeExactPose(frame), latticeExactPose(local));
              expect(exactPoseLattice(composed)).toEqual(latticeComposed(frame, local));
            }
          }
        }
      }
    }
    for (const a of vectors.laid) {
      for (const b of vectors.laid) {
        const frame = pose16(coefficients(a.laid.position), a.laid.heading + 5);
        const local = pose16(coefficients(b.laid.position), b.laid.heading);
        const composed = composeExactPose(
          laidExactPose({ placement: frame, yPlates: a.laid.yPlates }),
          laidExactPose({ placement: local, yPlates: b.laid.yPlates }),
        );
        const laid = exactPoseLaid(composed);
        expect(laid && pose16Equals(laid.placement, composePose16(frame, local))).toBe(true);
        expect(laid?.yPlates).toBe(a.laid.yPlates + b.laid.yPlates);
      }
    }
  });
});
