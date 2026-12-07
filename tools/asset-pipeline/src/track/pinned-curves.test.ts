import { readFileSync } from "node:fs";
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
const LOCK = new URL("../../ldraw.lock.json", import.meta.url);
const PLASTIC_CURVE_FILE = "parts/53400.dat";
const PLASTIC_HELP_LINE = 7;

const PINNED_TRACK = ["53401", "53400", "74746", "74747"];

function catalogPieces() {
  const { pieces } = buildTrackCatalog(new LdrawLibrary([PINNED_LIBRARY]), PINNED_TRACK);
  const piece = (part: string) => {
    const found = pieces.find((candidate) => candidate.part === `ldraw:${part}`);
    if (found === undefined) throw new Error(`the catalog has no ${part}`);
    return found;
  };
  return { plastic: piece("53400"), nineVolt: piece("74747") };
}

let pinned: ReturnType<typeof catalogPieces> | undefined;

function pinnedPieces(): ReturnType<typeof catalogPieces> {
  pinned ??= catalogPieces();
  return pinned;
}

it("takes the plastic curve's exit from its own file's !HELP rotation point, labelled with the file, line and pinned hash, though its printed ends sit off the R40 chord by more than the residual, while the 9V curve's exit certifies by the field test", () => {
  const { plastic, nineVolt } = pinnedPieces();
  const chordAsPrinted = 2 * PLASTIC_END_X_AS_PRINTED;
  const chordOfR40 = 2 * R40_LDU * Math.sin(HALF_TURN_STEP_RADIANS);
  const chordErrorAlongEntry = (chordAsPrinted - chordOfR40) * Math.cos(HALF_TURN_STEP_RADIANS);
  const lock = JSON.parse(readFileSync(LOCK, "utf8")) as { files: Record<string, string> };

  const [, plasticExit] = plastic.connectors;
  const [, nineVoltExit] = nineVolt.connectors;

  expect(plasticExit?.status).toBe("certified");
  expect(plastic.poseSource).toEqual({
    kind: "ldraw-help",
    file: PLASTIC_CURVE_FILE,
    line: PLASTIC_HELP_LINE,
    text: "0 !HELP The rotation point is at 0/0/-800",
    sha256: lock.files[PLASTIC_CURVE_FILE],
  });
  expect(plasticExit?.residualLdu).toBeCloseTo(chordErrorAlongEntry, PRINTED_DIGITS);
  expect(plasticExit?.residualLdu).toBeGreaterThan(CERTIFIED_RESIDUAL_LIMIT_LDU);
  expect(nineVoltExit?.status).toBe("certified");
  expect(nineVolt.poseSource).toBeUndefined();
  expect(nineVoltExit?.coefficients).toEqual(plasticExit?.coefficients);
});

it("identifies both curves' rails from their own end faces", () => {
  const { plastic, nineVolt } = pinnedPieces();

  expect(plastic.connectors.map((connector) => [connector.status, connector.railPart])).toEqual([
    ["certified", "ldraw:53401"],
    ["certified", "ldraw:53401"],
  ]);
  expect(nineVolt.connectors.map((connector) => [connector.status, connector.railPart])).toEqual([
    ["certified", "ldraw:74746"],
    ["certified", "ldraw:74746"],
  ]);
});
