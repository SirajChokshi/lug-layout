import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";
import { findTrackEnds } from "./track-ends.ts";

const PINNED_LIBRARIES = ["../../../../.cache/ldraw/", "../../../../.cache/ldraw-audit/"].map(
  (path) => fileURLToPath(new URL(path, import.meta.url)),
);
const root = mkdtempSync(join(tmpdir(), "end-faces-"));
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

function endFace(x: number, from: number, to: number): string {
  return `4 16 ${x} 0 ${from} ${x} 0 ${to} ${x} 8 ${to} ${x} 8 ${from}`;
}

function railHead(z: number): string {
  return `1 16 0 -16 ${z} 160 0 0 0 1 0 0 0 3 head.dat`;
}

const DECK = "4 16 -160 8 -80 160 8 -80 160 8 80 -160 8 80";

writePart("user-track", "User-made straight: two rail heads over a deck with end faces", [
  railHead(50),
  railHead(-50),
  DECK,
  endFace(-160, -80, 80),
  endFace(160, -80, 80),
]);
writePart("user-track-short-face", "User-made straight whose -x face stops partway across a rail", [
  railHead(50),
  railHead(-50),
  DECK,
  endFace(-160, -80, 50),
  endFace(160, -80, 80),
]);
writePart("user-one-rail", "User-made straight with a single rail head", [
  railHead(50),
  DECK,
  endFace(-160, -80, 80),
  endFace(160, -80, 80),
]);
writePart("user-double-gauge", "User-made deck whose faces span two rail pairs", [
  railHead(70),
  railHead(30),
  railHead(-30),
  railHead(-70),
  DECK,
  endFace(-160, -80, 80),
  endFace(160, -80, 80),
]);
writePart(
  "user-siding-part",
  "User-made custom part: two 9V straights turned a quarter and off the origin and a plastic straight, on a baseplate",
  [
    "1 16 300 0 -140 0 0 1 0 1 0 -1 0 0 74746.dat",
    "1 16 500 0 -140 0 0 1 0 1 0 -1 0 0 74746.dat",
    "1 16 -500 0 40 1 0 0 0 1 0 0 0 1 53401.dat",
    "1 2 400 8 -140 1 0 0 0 1 0 0 0 1 3811.dat",
  ],
);
writePart("user-printed-offset", "Hand-built part: a 9V straight placed at a 3-decimal offset", [
  "1 16 10.125 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
]);

afterAll(() => rmSync(root, { recursive: true, force: true }));

function facing(outward: number): readonly [number, number] {
  return [Math.round(Math.cos(outward)) + 0, Math.round(Math.sin(outward)) + 0];
}

describe("track ends from end faces", () => {
  const library = new LdrawLibrary([root, ...PINNED_LIBRARIES]);
  const ends = (part: string) =>
    findTrackEnds(library, part).map((end) => ({
      x: end.x,
      z: end.z,
      facing: facing(end.outward),
    }));

  it("find a user-made track's ends at the middle of the faces its rails run out of, facing away from the rails", () => {
    expect(ends("user-track")).toEqual([
      { x: -160, z: 0, facing: [-1, 0] },
      { x: 160, z: 0, facing: [1, 0] },
    ]);
  });

  it("find the ends of a user-made part that turns official track, moves it off the origin and sets it on a baseplate", () => {
    expect(ends("user-siding-part")).toEqual([
      { x: -660, z: 40, facing: [-1, 0] },
      { x: -340, z: 40, facing: [1, 0] },
      { x: 300, z: -300, facing: [0, -1] },
      { x: 300, z: 20, facing: [0, 1] },
      { x: 500, z: -300, facing: [0, -1] },
      { x: 500, z: 20, facing: [0, 1] },
    ]);
  });

  it("carry the precision of the printed decimals that place each end's face", () => {
    const [entry, exit] = findTrackEnds(library, "user-printed-offset");
    expect(entry?.x).toBe(-149.875);
    expect(entry?.toleranceLdu).toBe(0.001);
    expect(exit?.x).toBe(170.125);
    expect(exit?.toleranceLdu).toBe(0.001);
    expect(findTrackEnds(library, "user-track").map((end) => end.toleranceLdu)).toEqual([
      1e-6, 1e-6,
    ]);
  });

  it("find no end on a face that stops partway across a rail", () => {
    expect(ends("user-track-short-face")).toEqual([{ x: 160, z: 0, facing: [1, 0] }]);
  });

  it("find no end where a face meets one rail head or two rail pairs", () => {
    expect(ends("user-one-rail")).toEqual([]);
    expect(ends("user-double-gauge")).toEqual([]);
  });

  it("find no ends on bricks, baseplates, road plates or flex track", () => {
    for (const part of ["3001", "3811", "44336", "64022c01"]) expect(ends(part)).toEqual([]);
  });
});
