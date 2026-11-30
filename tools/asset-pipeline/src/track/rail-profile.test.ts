import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { LdrawLibrary } from "../ldraw/library.ts";
import { measureRailProfile } from "./rail-profile.ts";

const SWITCH_FACE_RULE_TIMEOUT_MS = 30_000;
const PINNED_LIBRARIES = ["../../../../.cache/ldraw/", "../../../../.cache/ldraw-audit/"].map(
  (path) => fileURLToPath(new URL(path, import.meta.url)),
);
const root = mkdtempSync(join(tmpdir(), "rail-profile-"));
mkdirSync(join(root, "parts", "s"), { recursive: true });
mkdirSync(join(root, "p"), { recursive: true });
writeFileSync(
  join(root, "p", "head.dat"),
  ["0 Head top", "4 16 -1 0 -1 1 0 -1 1 0 1 -1 0 1"].join("\n"),
);
writeFileSync(
  join(root, "parts", "s", "head-tenth.dat"),
  ["0 ~Rail head at a tenth", "1 16 0 0 0 1 0 0 0 1 0 0 0 0.1 head.dat"].join("\n"),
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

const DECK = [
  "4 16 -160 8 -80 160 8 -80 160 8 80 -160 8 80",
  "4 16 -160 0 -80 -160 0 80 -160 8 80 -160 8 -80",
  "4 16 160 0 -80 160 0 80 160 8 80 160 8 -80",
];

writePart(
  "user-decimal-rails",
  "User-made straight whose rail heads are scaled by decimal literals",
  [
    "1 16 0 -16 50 160 0 0 0 1 0 0 0 3.1 head.dat",
    "1 16 0 -16 -50 160 0 0 0 1 0 0 0 31 s\\head-tenth.dat",
    ...DECK,
  ],
);
writePart(
  "user-kinked-rails",
  "User-made track whose rail heads bend within two studs of each end",
  [
    "4 16 -160 -16 47 160 -16 37 160 -16 43 -160 -16 53",
    "4 16 -160 -16 -53 160 -16 -63 160 -16 -57 -160 -16 -47",
    ...DECK,
  ],
);
writePart(
  "user-turned-switch",
  "User-made part: a 9V right switch turned a quarter, moved off the origin, and a 9V curve",
  ["1 16 100 0 -40 0 0 1 0 1 0 -1 0 0 75541-f1.dat", "1 16 -900 0 0 1 0 0 0 1 0 0 0 1 74747.dat"],
);
writePart("user-curve", "User-made part: a 9V curve off the origin", [
  "1 16 -900 0 40 1 0 0 0 1 0 0 0 1 74747.dat",
]);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("rail profiles", () => {
  const library = new LdrawLibrary([root, ...PINNED_LIBRARIES]);

  it("read a user-made track's rails one stud inside its first end, composing the decimal literals exactly", () => {
    expect(53.1 - 46.9).toBe(6.200000000000003);
    expect(measureRailProfile(library, "user-decimal-rails")).toEqual({
      part: "user-decimal-rails",
      section: { x: "-140", z: "0", across: "z" },
      railTopY: "-16",
      railHeads: [
        { from: "-53.1", to: "-46.9" },
        { from: "46.9", to: "53.1" },
      ],
      railCentreSpacingLdu: "100",
      innerGaugeLdu: "93.8",
      innerGaugeMm: "37.52",
      railHeadWidthLdu: "6.2",
      trackWidthLdu: "160",
      railTopAboveUndersideLdu: "24",
    });
  });

  it(
    "read official rails in a user-made part from an end facing a part axis, across x when the track runs along z",
    () => {
      const profile = measureRailProfile(library, "user-turned-switch");
      expect(profile?.section).toEqual({ x: "100", z: "-340", across: "x" });
      expect(profile?.railHeads).toEqual([
        { from: "-53.625", to: "-47.375" },
        { from: "47.375", to: "53.625" },
      ]);
      expect(profile?.railTopAboveUndersideLdu).toBe("24");
    },
    SWITCH_FACE_RULE_TIMEOUT_MS,
  );

  it("read no profile where the rails bend within two studs of every end, as on a curve", () => {
    expect(measureRailProfile(library, "user-kinked-rails")).toBeNull();
    expect(measureRailProfile(library, "user-curve")).toBeNull();
  });
});
