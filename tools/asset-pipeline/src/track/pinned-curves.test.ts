import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";
import { buildTrackCatalog } from "./track-catalog.ts";
import { CERTIFIED_RESIDUAL_LIMIT_LDU } from "./track-ends.ts";

const PINNED_LIBRARY = fileURLToPath(new URL("../../../../.cache/ldraw/", import.meta.url));
const R40_LDU = 800;
const HALF_TURN_STEP_RADIANS = Math.PI / 16;
const PLASTIC_END_X_AS_PRINTED = 156.073;
const PRINTED_DIGITS = 12;

const PINNED_TRACK = ["53401", "53400", "74746", "74747"];

function pinnedPieces() {
  const { pieces } = buildTrackCatalog(new LdrawLibrary([PINNED_LIBRARY]), PINNED_TRACK);
  const piece = (part: string) => {
    const found = pieces.find((candidate) => candidate.part === `ldraw:${part}`);
    if (found === undefined) throw new Error(`the catalog has no ${part}`);
    return found;
  };
  return { plastic: piece("53400"), nineVolt: piece("74747") };
}

it("keeps the plastic curve's exit unverified, because its printed ends sit off the R40 chord, while the 9V curve's exit certifies", () => {
  const { plastic, nineVolt } = pinnedPieces();
  const chordAsPrinted = 2 * PLASTIC_END_X_AS_PRINTED;
  const chordOfR40 = 2 * R40_LDU * Math.sin(HALF_TURN_STEP_RADIANS);
  const chordErrorAlongEntry = (chordAsPrinted - chordOfR40) * Math.cos(HALF_TURN_STEP_RADIANS);

  const [, plasticExit] = plastic.connectors;
  const [, nineVoltExit] = nineVolt.connectors;

  expect(plasticExit?.status).toBe("unverified");
  expect(plasticExit?.residualLdu).toBeCloseTo(chordErrorAlongEntry, PRINTED_DIGITS);
  expect(plasticExit?.residualLdu).toBeGreaterThan(CERTIFIED_RESIDUAL_LIMIT_LDU);
  expect(nineVoltExit?.status).toBe("certified");
  expect(nineVoltExit?.coefficients).toEqual(plasticExit?.coefficients);
});

it("identifies both curves' rails from their own end faces, the unverified plastic curve's as well", () => {
  const { plastic, nineVolt } = pinnedPieces();

  expect(plastic.connectors.map((connector) => [connector.status, connector.railPart])).toEqual([
    ["unverified", "ldraw:53401"],
    ["unverified", "ldraw:53401"],
  ]);
  expect(nineVolt.connectors.map((connector) => [connector.status, connector.railPart])).toEqual([
    ["certified", "ldraw:74746"],
    ["certified", "ldraw:74746"],
  ]);
});
