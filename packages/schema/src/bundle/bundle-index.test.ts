import { ZETA16_ORDER } from "@brr/math";
import { expect, it } from "vitest";
import { decode } from "../decode/index.ts";
import { BundleIndex } from "./index.ts";

const MIRROR = { kind: "github-mirror", repo: "ldraw/mirror", commit: "abc", root: "" };
const UNHASHED = "0".repeat(64);

const PUBLISHED_BEFORE_BRUSHES = {
  bundleVersion: "0123456789abcdef",
  unit: "LDU",
  upAxis: "+Y",
  lod: "standard",
  source: MIRROR,
  studPrimitives: [],
  colors: [],
  models: [],
  catalogParts: [],
  modified: "",
  disclaimer: "",
  inputs: { ldraw: MIRROR, omr: MIRROR, lockSha256: UNHASHED, paletteSha256: UNHASHED },
  trackCatalog: { n: ZETA16_ORDER, pieces: [] },
  trackShapes: [],
  tablePlane: { depthBelowTopLdu: 8 },
  levelCrossing: { systems: [], ramps: [] },
  pierCourses: { courses: [], stacks: [], caps: [], capStacks: [] },
  compiler: null,
  connectors: { file: "connectors.json" },
  connectivity: { file: "connectivity.json" },
  crosswalk: { file: "crosswalk.json" },
  partTable: { file: "parts.json" },
  creditTable: { file: "credits.json" },
  thumbnails: [],
};

const BRUSH = {
  id: "rebrickable-theme:236",
  name: "9V",
  aliases: [],
  systems: [],
  colors: [],
  source: "Rebrickable theme 236",
};

it("decodes an index published before track brushes, which carries none", () => {
  const decoded = decode(BundleIndex, PUBLISHED_BEFORE_BRUSHES);

  expect(decoded.ok ? decoded.value.trackBrushes : decoded.issues).toBeUndefined();
});

it("still checks the track brushes an index carries", () => {
  const decoded = decode(BundleIndex, {
    ...PUBLISHED_BEFORE_BRUSHES,
    trackBrushes: [BRUSH, { ...BRUSH, name: "9V again" }],
  });

  expect(decoded.ok ? [] : decoded.issues.map((issue) => issue.message)).toEqual([
    "every brush has its own id",
  ]);
});
