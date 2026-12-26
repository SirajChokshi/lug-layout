import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TrackPiece } from "@brr/schema/bundle";
import * as v from "valibot";
import { expect, it } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";
import {
  measuredCurveSources,
  readThirdPartyTrack,
  thirdPartyRoot,
} from "../third-party/third-party-sources.ts";
import { buildTrackCatalog, type MeasuredCurveSource } from "./track-catalog.ts";
import { CERTIFIED_RESIDUAL_LIMIT_LDU } from "./track-ends.ts";

const PINNED_LIBRARY = fileURLToPath(new URL("../../../../.cache/ldraw/", import.meta.url));
const PINNED_THIRD_PARTY = fileURLToPath(
  new URL("../../../../.cache/third-party/", import.meta.url),
);
const THIRD_PARTY_TRACK = fileURLToPath(new URL("../../third-party-track.json", import.meta.url));
const USERS_CURVE = "my-own-curve";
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

function usersCurveOf(vendorPart: string): string {
  const root = mkdtempSync(join(tmpdir(), "users-curve-"));
  mkdirSync(join(root, "parts"));
  writeFileSync(
    join(root, "parts", `${USERS_CURVE}.dat`),
    [
      `0 A user's own curve, of ${vendorPart}`,
      `0 Name: ${USERS_CURVE}.dat`,
      "0 Author: a user",
      "0 !LDRAW_ORG Unofficial_Part",
      `1 16 0 0 0 1 0 0 0 1 0 0 0 1 ${vendorPart}.dat`,
      "",
    ].join("\n"),
  );
  return root;
}

it("gives a user's own curve built from a pinned third-party curve the colour its own rail heads are drawn in on each measured end face, read as the vendor's own curve is read, and the bundle's piece schema keeps it", async () => {
  const file = await readThirdPartyTrack(THIRD_PARTY_TRACK);
  const [source] = file.sources;
  const [vendor] = measuredCurveSources(file, PINNED_THIRD_PARTY);
  const vendorPart = vendor?.parts[0];
  if (source === undefined || vendor === undefined || vendorPart === undefined) {
    throw new Error("third-party-track.json pins no curve");
  }
  const users: MeasuredCurveSource = {
    ...vendor,
    parts: [USERS_CURVE],
    library: new LdrawLibrary([
      usersCurveOf(vendorPart),
      thirdPartyRoot(PINNED_THIRD_PARTY, source),
    ]),
  };
  const railColors = [vendor, users].map((measured) => {
    const { pieces } = buildTrackCatalog(
      new LdrawLibrary([PINNED_LIBRARY]),
      [],
      [{ ...measured, parts: measured.parts.slice(0, 1) }],
    );
    const [piece] = pieces;
    if (piece === undefined) throw new Error(`${measured.parts[0]} is not offered`);
    return v.parse(TrackPiece, piece).connectors.map(({ railColor }) => railColor);
  });
  const [vendorColors, usersColors] = railColors;

  expect(vendorColors?.every((color) => typeof color === "number")).toBe(true);
  expect(usersColors).toEqual(vendorColors);
});

it("builds a catalog of a renamed metal curve beside a renamed pair of switch positions", () => {
  const root = mkdtempSync(join(tmpdir(), "renamed-track-"));
  try {
    mkdirSync(join(root, "parts"));
    const renamed = [
      ["3229bc01", "my-metal-curve"],
      ["75541-f1", "my-yard-points-a"],
      ["75541-f2", "my-yard-points-b"],
    ] as const;
    for (const [original, name] of renamed) {
      const lines = readFileSync(join(PINNED_LIBRARY, "parts", `${original}.dat`), "utf8").split(
        "\n",
      );
      lines[0] = `0 My yard track ${name}`;
      writeFileSync(join(root, "parts", `${name}.dat`), lines.join("\n"));
    }
    const { pieces } = buildTrackCatalog(new LdrawLibrary([root, PINNED_LIBRARY]), [
      "74746",
      ...renamed.map(([, name]) => name),
    ]);
    expect(
      pieces.map((piece) => {
        const parsed = v.parse(TrackPiece, piece);
        return [parsed.part, parsed.railJoint ?? false, parsed.form ?? null];
      }),
    ).toEqual([
      ["ldraw:74746", false, null],
      ["ldraw:my-metal-curve", true, null],
      ["ldraw:my-yard-points-a", false, { others: ["ldraw:my-yard-points-b"], setRoute: 0 }],
      ["ldraw:my-yard-points-b", false, { others: ["ldraw:my-yard-points-a"], setRoute: 1 }],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
