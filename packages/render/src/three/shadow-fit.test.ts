import { describe, expect, it } from "vitest";
import {
  FIT_CENTRE_X,
  FIT_CENTRE_Z,
  FIT_REACH,
  FIT_SCENE_MAX_X,
  FIT_SCENE_MAX_Z,
  FIT_SCENE_MIN_X,
  FIT_SCENE_MIN_Z,
  ShadowFit,
} from "./shadow-fit.ts";

const TABLE = [0, 6_400, 0, 3_200] as const;
const HALL = [-100_000, 100_000, -100_000, 100_000] as const;

type Scene = readonly [minX: number, maxX: number, minZ: number, maxZ: number];

function fitAround(
  fit: ShadowFit,
  [minX, maxX, minZ, maxZ]: Scene,
  centreX: number,
  centreZ: number,
  reach: number,
): boolean {
  const wanted = fit.wanted;
  wanted[FIT_SCENE_MIN_X] = minX;
  wanted[FIT_SCENE_MAX_X] = maxX;
  wanted[FIT_SCENE_MIN_Z] = minZ;
  wanted[FIT_SCENE_MAX_Z] = maxZ;
  wanted[FIT_CENTRE_X] = centreX;
  wanted[FIT_CENTRE_Z] = centreZ;
  wanted[FIT_REACH] = reach;
  return fit.fit();
}

function fitted(fit: ShadowFit): ReadonlyArray<number> {
  return [fit.minX, fit.maxX, fit.minZ, fit.maxZ];
}

describe("ShadowFit", () => {
  it("covers a whole table seen from far enough, and keeps that fit while the view moves over it", () => {
    const fit = new ShadowFit();
    const first = fitAround(fit, TABLE, 3_200, 1_600, 20_000);
    const panned = fitAround(fit, TABLE, 2_000, 1_000, 18_000);

    expect({ first, panned, fit: fitted(fit) }).toEqual({
      first: true,
      panned: false,
      fit: [0, 6_400, 0, 3_200],
    });
  });

  it("refits with a margin once the view leaves its fit or narrows to under half of it, and never past the scene", () => {
    const fit = new ShadowFit();
    fitAround(fit, HALL, 0, 0, 1_000);
    const first = fitted(fit);
    const inside = fitAround(fit, HALL, 400, 0, 1_000);
    const left = fitAround(fit, HALL, 1_000, 0, 1_000);
    const moved = fitted(fit);
    const narrowed = fitAround(fit, HALL, 1_000, 0, 300);
    const atEdge = fitAround(fit, TABLE, 0, 0, 1_000);

    expect({ first, inside, left, moved, narrowed, atEdge, edge: fitted(fit) }).toEqual({
      first: [-1_500, 1_500, -1_500, 1_500],
      inside: false,
      left: true,
      moved: [-500, 2_500, -1_500, 1_500],
      narrowed: true,
      atEdge: true,
      edge: [0, 1_250, 0, 1_250],
    });
  });

  it("fits nothing while the view and the scene don't overlap, and forgets its fit when cleared", () => {
    const fit = new ShadowFit();
    const apart = fitAround(fit, TABLE, 50_000, 50_000, 1_000);
    const before = fit.hasFit;
    fitAround(fit, TABLE, 3_200, 1_600, 20_000);
    fit.clear();

    expect({ apart, before, after: fit.hasFit }).toEqual({
      apart: false,
      before: false,
      after: false,
    });
  });
});
