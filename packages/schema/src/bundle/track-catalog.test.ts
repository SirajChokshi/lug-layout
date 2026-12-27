import { pose16, pose16Equals, ZETA16_ORDER, zeta16 } from "@brr/math";
import { describe, expect, it } from "vitest";
import { decode } from "../decode/index.ts";
import { TrackCatalog } from "./index.ts";

const straight53401 = {
  id: "ldraw:53401",
  part: "ldraw:53401",
  title: "Train Track 6 Studs Wide Straight",
  kind: "straight",
  system: "ldraw:53401",
  joinClass: "lego-train",
  status: "certified",
  connectors: [
    {
      coefficients: ["0", "0", "0", "0", "0", "0", "0", "0"],
      heading: 8,
      status: "certified",
      residualLdu: 0,
    },
    {
      coefficients: ["16", "0", "0", "0", "0", "0", "0", "0"],
      heading: 0,
      status: "certified",
      residualLdu: 0,
    },
  ],
  routes: [{ from: 0, to: 1, lengthLdu: 320, segments: [{ kind: "straight", lengthLdu: 320 }] }],
  size: { straightStuds: 16, turnSteps: 0, radiusStuds: null },
  partFrame: { xLdu: 160, zLdu: 0, headingHalfSteps: 0 },
};

function catalogWith(...pieces: ReadonlyArray<unknown>): unknown {
  return { n: ZETA16_ORDER, pieces };
}

function myPoints(position: string, form: unknown): unknown {
  const [points] = straight53401.connectors;
  const [through] = straight53401.routes;
  return {
    ...straight53401,
    id: `ldraw:my-points-${position}`,
    part: `ldraw:my-points-${position}`,
    title: `My points ${position}`,
    kind: "switch",
    connectors: [
      ...straight53401.connectors,
      { ...points, coefficients: ["0", "0", "0", "40", "-40", "0", "0", "-16"], heading: 15 },
    ],
    routes: [through, { ...through, to: 2 }],
    form,
  };
}

function issuesOf(catalog: unknown): ReadonlyArray<string> {
  const decoded = decode(TrackCatalog, catalog);
  return decoded.ok ? [] : decoded.issues.map((issue) => `${issue.path}: ${issue.message}`);
}

describe("TrackCatalog", () => {
  it("turns connector coefficients into exact poses", () => {
    const decoded = decode(TrackCatalog, catalogWith(straight53401));
    if (!decoded.ok) throw new Error(JSON.stringify(decoded.issues));
    const [first, second] = decoded.value.pieces[0]?.connectors ?? [];
    const far = pose16(zeta16([16n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
    expect(second !== undefined && pose16Equals(second.pose, far)).toBe(true);
    expect(first?.pose.heading).toBe(8);
  });

  it("refuses a system named after a piece outside it", () => {
    const decoded = decode(TrackCatalog, catalogWith({ ...straight53401, system: "ldraw:74746" }));
    expect(decoded.ok ? [] : decoded.issues.map((issue) => issue.message)).toEqual([
      "every LDraw track system must be named after one of its own pieces",
    ]);
  });

  it("refuses a route that joins a connector to itself", () => {
    const loop = { ...straight53401, routes: [{ ...straight53401.routes[0], to: 0 }] };
    expect(decode(TrackCatalog, catalogWith(loop))).toEqual({
      ok: false,
      issues: [
        {
          path: "$.pieces.0",
          message: "every route must join two different connectors of its piece",
        },
      ],
    });
  });

  it("reads the two positions of a builder's own points, each naming the other and its set route", () => {
    const closed = myPoints("closed", { others: ["ldraw:my-points-thrown"], setRoute: 0 });
    const thrown = myPoints("thrown", { others: ["ldraw:my-points-closed"], setRoute: 1 });
    const decoded = decode(TrackCatalog, catalogWith(straight53401, closed, thrown));
    if (!decoded.ok) throw new Error(JSON.stringify(decoded.issues));

    expect(decoded.value.pieces.map((piece) => piece.form)).toEqual([
      undefined,
      { others: ["ldraw:my-points-thrown"], setRoute: 0 },
      { others: ["ldraw:my-points-closed"], setRoute: 1 },
    ]);
  });

  it("refuses a position that sets a route its piece doesn't have, one whose other position isn't in the catalog or doesn't name it back, and two that set the same route", () => {
    const closed = myPoints("closed", { others: ["ldraw:my-points-thrown"], setRoute: 0 });
    const paired =
      "every position's other positions must be pieces of the catalog that name it back and set another route";

    expect(
      issuesOf(
        catalogWith(
          straight53401,
          closed,
          myPoints("thrown", { others: ["ldraw:my-points-closed"], setRoute: 2 }),
        ),
      ),
    ).toEqual(["$.pieces.2: a position must set one of its piece's routes"]);
    expect(issuesOf(catalogWith(straight53401, closed))).toEqual([`$: ${paired}`]);
    expect(issuesOf(catalogWith(straight53401, closed, myPoints("thrown", undefined)))).toEqual([
      `$: ${paired}`,
    ]);
    expect(
      issuesOf(
        catalogWith(
          straight53401,
          closed,
          myPoints("thrown", { others: ["ldraw:my-points-closed"], setRoute: 0 }),
        ),
      ),
    ).toEqual([`$: ${paired}`]);
  });

  it("refuses a coefficient that is not an integer", () => {
    const [connector] = straight53401.connectors;
    const fractional = {
      ...straight53401,
      connectors: [{ ...connector, coefficients: ["0.5", "0", "0", "0", "0", "0", "0", "0"] }],
    };
    const decoded = decode(TrackCatalog, catalogWith(fractional));
    expect(decoded.ok ? [] : decoded.issues.map((issue) => issue.path)).toEqual([
      "$.pieces.0.connectors.0.coefficients.0",
    ]);
  });
});
