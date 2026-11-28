import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";
import { buildTrackCatalog } from "./track-catalog.ts";

const root = mkdtempSync(join(tmpdir(), "track-catalog-"));
mkdirSync(join(root, "parts"), { recursive: true });
mkdirSync(join(root, "p"), { recursive: true });
writeFileSync(
  join(root, "p", "head.dat"),
  ["0 Head top", "4 16 -1 0 -1 1 0 -1 1 0 1 -1 0 1"].join("\n"),
);

function writeStraightTrack(
  name: string,
  faceHalfWidth: number,
  headCentres: ReadonlyArray<number>,
): void {
  const face = (x: number) =>
    `4 16 ${x} 0 -${faceHalfWidth} ${x} 0 ${faceHalfWidth} ${x} 8 ${faceHalfWidth} ${x} 8 -${faceHalfWidth}`;
  writeFileSync(
    join(root, "parts", `${name}.dat`),
    [
      `0 Custom 9V Straight with end faces ${2 * faceHalfWidth} LDU wide`,
      `0 Name: ${name}.dat`,
      "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
      face(-160),
      face(160),
      ...headCentres.map((z) => `1 16 0 -16 ${z} 160 0 0 0 1 0 0 0 3 head.dat`),
      "4 16 -160 8 -160 160 8 -160 160 8 160 -160 8 160",
    ].join("\r\n"),
  );
}

writeStraightTrack("custom-wide-track", 140, [-120, 120]);
writeStraightTrack("custom-narrow-track", 40, [-70, -30, 30, 70]);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("track pieces", () => {
  const library = new LdrawLibrary([root]);

  function halfSpacings(part: string) {
    const [checks] = buildTrackCatalog(library, [part]).checks;
    return checks?.connectors.map((connector) => connector.railHalfSpacingLdu);
  }

  it("read a wide track's rails across its own end faces", () => {
    expect(halfSpacings("custom-wide-track")).toEqual([
      { numerator: "120", denominator: "1" },
      { numerator: "120", denominator: "1" },
    ]);
  });

  it("read only a narrow track's own rails when other rail heads lie beyond its end faces", () => {
    expect(halfSpacings("custom-narrow-track")).toEqual([
      { numerator: "30", denominator: "1" },
      { numerator: "30", denominator: "1" },
    ]);
  });
});
