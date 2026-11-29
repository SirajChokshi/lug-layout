import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";
import { identifyEndRail, measuredRails, midpointOf } from "./end-rails.ts";
import { flatPolygons } from "./rail-heads.ts";
import { measureRailProfile } from "./rail-profile.ts";
import { findTrackEnds, relativeToEntry } from "./track-ends.ts";

const root = mkdtempSync(join(tmpdir(), "end-rails-"));
mkdirSync(join(root, "parts"), { recursive: true });
mkdirSync(join(root, "p"), { recursive: true });
writeFileSync(
  join(root, "p", "head.dat"),
  ["0 Head top", "4 16 -1 0 -1 1 0 -1 1 0 1 -1 0 1"].join("\n"),
);

const TURNED_11_25 = "0.98079 0 0.19509 0 1 0 -0.19509 0 0.98079";

function writePart(name: string, title: string, lines: ReadonlyArray<string>): void {
  writeFileSync(
    join(root, "parts", `${name}.dat`),
    [`0 ${title}`, `0 Name: ${name}.dat`, ...lines].join("\r\n"),
  );
}

function halfHead(xFrom: number, xTo: number, zFrom: number, zTo: number): string {
  const x = (xFrom + xTo) / 2;
  const z = (zFrom + zTo) / 2;
  return `1 16 ${x} -16 ${z} ${(xTo - xFrom) / 2} 0 0 0 1 0 0 0 ${(zTo - zFrom) / 2} head.dat`;
}

function halfLappedStraight(inner: number, outer: number): ReadonlyArray<string> {
  const middle = (inner + outer) / 2;
  return [
    halfHead(-166.5, 147.5, middle, outer),
    halfHead(-147.5, 166.5, inner, middle),
    halfHead(-147.5, 166.5, -outer, -middle),
    halfHead(-166.5, 147.5, -middle, -inner),
    "4 16 -160 8 -80 160 8 -80 160 8 80 -160 8 80",
    "4 16 -160 0 -80 -160 0 80 -160 8 80 -160 8 -80",
    "4 16 160 0 -80 160 0 80 160 8 80 160 8 -80",
  ];
}

writePart("user-straight", "User-made 9V straight whose rail heads end in a half-lap", [
  ...halfLappedStraight(47, 53),
]);
writePart(
  "user-turned-straight",
  "User-made 9V part: that straight turned 11.25° by printed decimals",
  [`1 16 0 0 0 ${TURNED_11_25} user-straight.dat`],
);
writePart("user-wide-heads", "User-made 9V straight with 7 LDU rail heads", [
  ...halfLappedStraight(46.5, 53.5),
]);
writePart("user-turned-wide-heads", "User-made 9V part: the 7 LDU straight turned 11.25°", [
  `1 16 0 0 0 ${TURNED_11_25} user-wide-heads.dat`,
]);
writePart("user-nearly-straight", "User-made 9V straight whose heads start 0.0002 LDU further in", [
  ...halfLappedStraight(47.0002, 53),
]);
writePart(
  "user-nubbed-straight",
  "User-made 9V straight with a nub at rail-top level on each end face",
  [...halfLappedStraight(47, 53), halfHead(-162, -155, -2, 2), halfHead(155, 162, -2, 2)],
);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("rails identified at track ends", () => {
  const library = new LdrawLibrary([root]);

  function endRails(measuredOn: ReadonlyArray<string>, part: string) {
    const rails = measuredRails(
      measuredOn.flatMap((measured) => measureRailProfile(library, measured) ?? []),
    );
    const flat = flatPolygons(library, part);
    const identified = findTrackEnds(library, part).map((end) =>
      identifyEndRail(
        flat,
        { centre: midpointOf(end.face), outward: end.outward, extremes: end.face },
        rails,
      ),
    );
    return {
      railParts: identified.map((rail) => rail.railPart),
      reasons: identified.map((rail) => rail.reason),
    };
  }

  it("identify a user-made straight's half-lapped heads, closed under the joint's half-turn, to the rail measured on it", () => {
    expect(endRails(["user-straight"], "user-straight").railParts).toEqual([
      "user-straight",
      "user-straight",
    ]);
  });

  it("identify the rails of a turned part whose pose doesn't certify, without certifying it", () => {
    const ends = relativeToEntry(findTrackEnds(library, "user-turned-straight"));
    const turned = endRails(["user-straight", "user-turned-straight"], "user-turned-straight");
    expect(ends.map((end) => end.fieldCertified)).toEqual([false, false]);
    expect(turned.railParts).toEqual(["user-straight", "user-straight"]);
  });

  it("record no rail where no measured rail is within 0.0005 LDU, naming the nearest", () => {
    const wide = endRails(["user-straight", "user-turned-wide-heads"], "user-turned-wide-heads");
    expect(wide.railParts).toEqual([null, null]);
    expect(wide.reasons?.[0]).toMatch(
      /^no measured rail lies within 0\.0005 LDU of its bands; the nearest, user-straight, is 0\.5\d* LDU off$/u,
    );
  });

  it("record no rail where two measured rails are within 0.0005 LDU", () => {
    const both = endRails(["user-straight", "user-nearly-straight"], "user-straight");
    expect(both.railParts).toEqual([null, null]);
    expect(both.reasons).toEqual([
      "2 measured rails lie within 0.0005 LDU of its bands",
      "2 measured rails lie within 0.0005 LDU of its bands",
    ]);
  });

  it("record no rail where the end face's heads don't close to two bands", () => {
    const nubbed = endRails(["user-straight", "user-nubbed-straight"], "user-nubbed-straight");
    expect(nubbed.railParts).toEqual([null, null]);
    expect(nubbed.reasons?.[0]).toBe(
      "its end face's rail heads, closed under the joint's half-turn, make 3 bands, not 2",
    );
  });
});
