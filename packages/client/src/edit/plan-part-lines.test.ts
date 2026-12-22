import { STUD_LDU, planeHypot, zeta16ToStuds } from "@brr/math";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { fixtureBundleLoader } from "./fixture-model.test-support.ts";
import { planPartLines } from "./plan-part-lines.ts";

const THOUSANDTHS = 1000;

function endKey(x: number, z: number): string {
  return `${Math.round(x * THOUSANDTHS)},${Math.round(z * THOUSANDTHS)}`;
}

it("starts and ends every track piece's centrelines on its own connectors, in its part's frame", async () => {
  const loader = fixtureBundleLoader();
  const index = await loader.loadIndex("standard");
  const pieces = index.trackCatalog.pieces;
  const checked = [];
  const tracks = index.catalogParts.filter((entry) => entry.role === "track");
  for (const shape of await loader.loadPartShapes("standard", tracks)) {
    const lines = planPartLines(shape, pieces);
    if (!lines) continue;
    const ends = new Set<string>();
    for (let s = 0; s < lines.centre.length; s += 2) {
      ends.add(endKey(lines.centre[s] ?? 0, lines.centre[s + 1] ?? 0));
    }
    for (const piece of pieces.filter((entry) => entry.part === shape.id)) {
      const { xLdu, zLdu, headingHalfSteps } = piece.partFrame;
      const angle = (headingHalfSteps * Math.PI) / 16;
      const missing = piece.connectors.flatMap(({ pose }) => {
        const at = zeta16ToStuds(pose.position);
        const dx = at.x * STUD_LDU - xLdu;
        const dz = at.z * STUD_LDU - zLdu;
        const x = Math.cos(angle) * dx + Math.sin(angle) * dz;
        const z = -Math.sin(angle) * dx + Math.cos(angle) * dz;
        const key = endKey(x, z);
        return ends.has(key) ? [] : [key];
      });
      checked.push({ piece: piece.id, missing });
    }
  }

  expect(checked.length).toBeGreaterThan(0);
  expect(checked.filter((entry) => entry.missing.length > 0)).toEqual([]);
});

function extent(points: Float32Array, axis: 0 | 1): readonly [number, number] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let i = axis; i < points.length; i += 2) {
    min = Math.min(min, points[i] ?? 0);
    max = Math.max(max, points[i] ?? 0);
  }
  return [min, max];
}

it("lays a straight piece's raised deck across its whole plan outline, sleeper end to sleeper end, and along its centreline end to end", async () => {
  const loader = fixtureBundleLoader();
  const index = await loader.loadIndex("standard");
  const pieces = index.trackCatalog.pieces;
  const decks = [];
  const plans = [];
  for (const part of index.catalogParts.filter((entry) => entry.role === "track")) {
    const own = pieces.filter((piece) => piece.part === part.id);
    const straight = own.every(
      (piece) =>
        piece.routes.length === 1 &&
        piece.routes[0]?.segments.every((segment) => segment.kind === "straight"),
    );
    if (own.length === 0 || !straight) continue;
    const [shape] = await loader.loadPartShapes("standard", [part]);
    const lines = shape ? planPartLines(shape, pieces) : null;
    if (!shape || !lines) continue;
    const outlineZ = (shape.outline?.flat() ?? []).map(([, z = 0]) => z / OUTLINE_UNITS_PER_LDU);
    decks.push({ part: part.id, across: extent(lines.deck, 1), along: extent(lines.deck, 0) });
    plans.push({
      part: part.id,
      across: [Math.min(...outlineZ), Math.max(...outlineZ)],
      along: extent(lines.centre, 0),
    });
  }

  expect(decks.length).toBeGreaterThan(0);
  expect(decks).toEqual(plans);
});

const SEGMENT_FLOATS = 4;
const HALF_WIDTH_SPREAD_LDU = 1;

function distanceToCentre(centre: Float32Array, x: number, z: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (let s = 0; s < centre.length; s += SEGMENT_FLOATS) {
    const ax = centre[s] ?? 0;
    const az = centre[s + 1] ?? 0;
    const dx = (centre[s + 2] ?? 0) - ax;
    const dz = (centre[s + 3] ?? 0) - az;
    const lengthSquared = dx * dx + dz * dz;
    const t =
      lengthSquared === 0
        ? 0
        : Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / lengthSquared));
    nearest = Math.min(nearest, planeHypot(x - ax - t * dx, z - az - t * dz));
  }
  return nearest;
}

it("cases a switch's or crossing's raised deck only along the outside of all its routes, never across its own deck", async () => {
  const loader = fixtureBundleLoader();
  const index = await loader.loadIndex("standard");
  const pieces = index.trackCatalog.pieces;
  const spreads = [];
  const tracks = index.catalogParts.filter((entry) => entry.role === "track");
  for (const shape of await loader.loadPartShapes("standard", tracks)) {
    const routes = pieces
      .filter((piece) => piece.part === shape.id)
      .reduce((count, piece) => count + piece.routes.length, 0);
    const lines = routes > 1 ? planPartLines(shape, pieces) : null;
    if (!lines || lines.deckEdges.length === 0) continue;
    const distances = [];
    for (let s = 0; s < lines.deckEdges.length; s += SEGMENT_FLOATS) {
      const x = ((lines.deckEdges[s] ?? 0) + (lines.deckEdges[s + 2] ?? 0)) / 2;
      const z = ((lines.deckEdges[s + 1] ?? 0) + (lines.deckEdges[s + 3] ?? 0)) / 2;
      distances.push(distanceToCentre(lines.centre, x, z));
    }
    spreads.push({
      part: shape.id,
      insideAnotherRoute: Math.max(...distances) - Math.min(...distances) > HALF_WIDTH_SPREAD_LDU,
    });
  }

  expect(spreads.length).toBeGreaterThan(0);
  expect(spreads.filter((entry) => entry.insideAnotherRoute)).toEqual([]);
});
