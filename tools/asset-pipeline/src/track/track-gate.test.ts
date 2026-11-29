import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exactRationalToFloat64 } from "@brr/math";
import { afterAll, describe, expect, it } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";
import { derivedTrack } from "../verify/facts.ts";
import type { MeasuredCurveSource } from "./track-catalog.ts";
import { libraryPartCandidate, type GatedPart, type TrackGate } from "./track-gate.ts";

const PINNED_LIBRARIES = ["../../../../.cache/ldraw-audit/", "../../../../.cache/ldraw/"].map(
  (path) => fileURLToPath(new URL(path, import.meta.url)),
);
const root = mkdtempSync(join(tmpdir(), "track-gate-"));
mkdirSync(join(root, "parts"), { recursive: true });
mkdirSync(join(root, "p"), { recursive: true });
writeFileSync(
  join(root, "p", "head.dat"),
  ["0 Head top", "4 16 -1 0 -1 1 0 -1 1 0 1 -1 0 1"].join("\n"),
);

function writePart(name: string, title: string, lines: ReadonlyArray<string>): void {
  writeFileSync(
    join(root, "parts", `${name}.dat`),
    [
      `0 ${title}`,
      `0 Name: ${name}.dat`,
      "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
      ...lines,
    ].join("\r\n"),
  );
}

function endFace(x: number): string {
  return `4 16 ${x} 0 -80 ${x} 0 80 ${x} 8 80 ${x} 8 -80`;
}

writePart(
  "user-turned-straight",
  "User-made part: a 9V straight turned a quarter, off the origin",
  ["1 16 37 0 -11 0 0 1 0 1 0 -1 0 0 74746.dat"],
);
writePart("user-hand-made-straight", "User-made straight: two rail heads over a deck", [
  "1 16 0 -16 50 160 0 0 0 1 0 0 0 3 head.dat",
  "1 16 0 -16 -50 160 0 0 0 1 0 0 0 3 head.dat",
  "4 16 -160 8 -80 160 8 -80 160 8 80 -160 8 80",
  endFace(-160),
  endFace(160),
]);

const library = new LdrawLibrary([root, ...PINNED_LIBRARIES]);

afterAll(() => rmSync(root, { recursive: true, force: true }));

function bandsInLdu(part: string): ReadonlyArray<ReadonlyArray<readonly [number, number]>> {
  return libraryPartCandidate(library, part).ends.map((bands) =>
    bands.map((band) => [exactRationalToFloat64(band.from), exactRationalToFloat64(band.to)]),
  );
}

describe("track gate candidates", () => {
  it("give a user's part holding the 9V straight turned and off the origin the straight's measured rail heads at both ends", () => {
    const nineVoltHeads = [
      [-53.625, -47.375],
      [47.375, 53.625],
    ];
    expect(bandsInLdu("user-turned-straight")).toEqual([nineVoltHeads, nineVoltHeads]);
  });

  it("give a hand-made straight the bands of its own rail heads", () => {
    const heads = [
      [-53, -47],
      [47, 53],
    ];
    expect(bandsInLdu("user-hand-made-straight")).toEqual([heads, heads]);
  });

  it("offer no end for a part with no end face, such as a baseplate", () => {
    expect(bandsInLdu("3811")).toEqual([]);
  });
});

function gated(part: string, riders: ReadonlyArray<string>): GatedPart {
  return { part, ends: [{ bands: 2, riders: [...riders], reason: "" }] };
}

function gate(parts: ReadonlyArray<GatedPart>): TrackGate {
  return {
    pool: { parts: 1, failed: [], wheelsets: 1, railway: ["ldraw:w#0"] },
    parts: [...parts],
  };
}

describe("the derived track set", () => {
  const vendor: MeasuredCurveSource = {
    id: "thirdparty-vendor",
    namespace: "vendor",
    vendor: "Vendor",
    library,
    parts: ["Ridden", "Unridden"],
  };

  it("holds the palette parts and vendor parts a railway wheelset rides, and leaves the rest out", () => {
    const track = derivedTrack(
      [{ id: "user-hand-made-straight" }, { id: "3811", role: "ground" }],
      [vendor],
      gate([
        gated("ldraw:user-hand-made-straight", ["ldraw:w#0"]),
        gated("ldraw:3811", []),
        gated("vendor:Ridden", ["ldraw:w#0"]),
        gated("vendor:Unridden", []),
      ]),
    );
    expect(track.parts).toEqual(["user-hand-made-straight"]);
    expect(track.thirdParty.map((source) => source.parts)).toEqual([["Ridden"]]);
  });

  it("refuses a palette part with no role that no railway wheelset rides", () => {
    expect(() =>
      derivedTrack(
        [{ id: "user-hand-made-straight" }],
        [],
        gate([gated("ldraw:user-hand-made-straight", [])]),
      ),
    ).toThrow(
      "ldraw:user-hand-made-straight has no palette role, and no railway wheelset rides any of its end faces",
    );
  });

  it("refuses a palette part that declares a role when a railway wheelset rides it", () => {
    expect(() =>
      derivedTrack(
        [{ id: "user-hand-made-straight", role: "road" }],
        [],
        gate([gated("ldraw:user-hand-made-straight", ["ldraw:w#0"])]),
      ),
    ).toThrow(
      "ldraw:user-hand-made-straight has palette role road, but a railway wheelset rides one of its end faces, so it is track",
    );
  });
});
