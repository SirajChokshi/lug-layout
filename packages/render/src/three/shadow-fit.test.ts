import { describe, expect, it } from "vitest";
import { ShadowFit } from "./shadow-fit.ts";

const TABLE = [0, 6_400, 0, 3_200] as const;
const HALL = [-100_000, 100_000, -100_000, 100_000] as const;

function fitted(fit: ShadowFit): ReadonlyArray<number> {
  return [fit.minX, fit.maxX, fit.minZ, fit.maxZ];
}

describe("ShadowFit", () => {
  it("covers a whole table seen from far enough, and keeps that fit while the view moves over it", () => {
    const fit = new ShadowFit();
    const first = fit.fit(...TABLE, 3_200, 1_600, 20_000);
    const panned = fit.fit(...TABLE, 2_000, 1_000, 18_000);

    expect({ first, panned, fit: fitted(fit) }).toEqual({
      first: true,
      panned: false,
      fit: [0, 6_400, 0, 3_200],
    });
  });

  it("refits with a margin once the view leaves its fit or narrows to under half of it, and never past the scene", () => {
    const fit = new ShadowFit();
    fit.fit(...HALL, 0, 0, 1_000);
    const first = fitted(fit);
    const inside = fit.fit(...HALL, 400, 0, 1_000);
    const left = fit.fit(...HALL, 1_000, 0, 1_000);
    const moved = fitted(fit);
    const narrowed = fit.fit(...HALL, 1_000, 0, 300);
    const atEdge = fit.fit(...TABLE, 0, 0, 1_000);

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
    const apart = fit.fit(...TABLE, 50_000, 50_000, 1_000);
    const before = fit.hasFit;
    fit.fit(...TABLE, 3_200, 1_600, 20_000);
    fit.clear();

    expect({ apart, before, after: fit.hasFit }).toEqual({
      apart: false,
      before: false,
      after: false,
    });
  });
});
