import { describe, expect, it } from "vitest";
import type { CrosswalkFile } from "@brr/schema/bundle";
import {
  AssemblyCompositionsFile,
  deriveAssemblyCompositions,
  type AssemblyCompositionInputs,
} from "./assembly-compositions.ts";
import type { LdrawPartFacts } from "./crosswalk.ts";
import { decode } from "@brr/schema/decode";

const WHITE = 15;
const YELLOW = 14;
const MINIFIG_LOWER_BODY = "61";
const MINIFIG_UPPER_BODY = "60";
const PARTS_SHA = "a".repeat(64);
const COLORS_SHA = "b".repeat(64);
const ARCHIVE_SHA = "c".repeat(64);
const LDRAW_COMMIT = "d".repeat(40);

function part(rebrickable: string | null) {
  return { rebrickable, bricklink: null, via: { rebrickable: null, bricklink: null } };
}

function color(rebrickable: number) {
  return { name: String(rebrickable), rebrickable, bricklink: null };
}

const crosswalk: CrosswalkFile = {
  format: 1,
  sources: {},
  parts: {
    "ldraw:76382p2a": part("973c27h01pr0003"),
    "ldraw:76382p83": part("973c01h01pr0083"),
    "ldraw:973p2a": part("973p2a"),
    "ldraw:973p83": part(null),
    "ldraw:3818": part("3818"),
    "ldraw:3819": part("3819"),
    "ldraw:3820": part("3820"),
    "ldraw:3001": part("3001"),
    "ldraw:3001-alias": part("3001-alias"),
  },
  colors: { [String(YELLOW)]: color(YELLOW), [String(WHITE)]: color(WHITE) },
  bricklinkParts: {},
  bricklinkPartVariants: {},
  bricklinkColors: {},
};

function facts(ldrawOrg: string, components: LdrawPartFacts["components"]): LdrawPartFacts {
  return { title: "", keywords: [], ldrawOrg, license: "", components };
}

const torsoWithArmsAndHands = (torso: string) => [
  { id: torso, color: 16 },
  { id: "3818", color: 16 },
  { id: "3819", color: 16 },
  { id: "3820", color: YELLOW },
  { id: "3820", color: YELLOW },
];

const ldrawParts = new Map<string, LdrawPartFacts>([
  ["76382p2a", facts("Shortcut UPDATE 2025-01", torsoWithArmsAndHands("973p2a"))],
  ["76382p83", facts("Shortcut UPDATE 2025-01", torsoWithArmsAndHands("973p83"))],
  ["3001-alias", facts("Alias UPDATE 2004-01", [{ id: "3001", color: 16 }])],
]);

const ldrawOf = new Map([
  ["973c27h01pr0003", "ldraw:76382p2a"],
  ["973c01h01pr0083", "ldraw:76382p83"],
  ["3001-alias", "ldraw:3001-alias"],
]);

function record(partNum: string, name: string, category = MINIFIG_LOWER_BODY) {
  return { part_num: partNum, name, part_cat_id: category, part_material: "Plastic" };
}

function derive(assemblies: ReadonlyArray<string>) {
  const inputs: AssemblyCompositionInputs = {
    assemblies,
    crosswalk,
    ldrawParts,
    ldrawOf: (rebrickable) => ldrawOf.get(rebrickable) ?? null,
    parts: [
      record("3815", "Hips"),
      record("3816", "Leg, Right"),
      record("3817", "Leg, Left"),
      record("970c27", "Hips and White Legs"),
      record("970c00", "Hips and Legs"),
      record("970c99", "Hips and Glittery Legs"),
      record("973c27h01pr0003", "Torso Chef, White Arms, Yellow Hands", MINIFIG_UPPER_BODY),
      record("3814", "Torso [Plain]", MINIFIG_UPPER_BODY),
      record("3818", "Arm, Right", MINIFIG_UPPER_BODY),
      record("3819", "Arm, Left", MINIFIG_UPPER_BODY),
      record("3820", "Minifig Hand", MINIFIG_UPPER_BODY),
      record("973c27h01", "Torso, White Arms, Yellow Hands [Plain]", MINIFIG_UPPER_BODY),
      record("973c27h27", "Torso, White Arms and Hands [Plain]", MINIFIG_UPPER_BODY),
      record(
        "973c27h01x",
        "Torso, Crown print, White Arms, Yellow Hands [Plain]",
        MINIFIG_UPPER_BODY,
      ),
      record("3001", "Brick 2 x 4", "11"),
    ],
    colors: [
      { id: WHITE, name: "White", external_ids: {} },
      { id: YELLOW, name: "Yellow", external_ids: {} },
    ],
    pins: {
      parts: PARTS_SHA,
      colors: COLORS_SHA,
      ldraw: { commit: LDRAW_COMMIT, archive: ARCHIVE_SHA },
    },
  };
  const derived = deriveAssemblyCompositions(inputs);
  expect(decode(AssemblyCompositionsFile, derived).ok).toBe(true);
  return derived;
}

describe("assembly compositions, from pinned sources only", () => {
  it("splits a plain torso named by its arm and hand colours into torso, arms and hands, and leaves a printed one whole", () => {
    const split = derive(["973c27h01", "973c27h27", "973c27h01x"]).compositions;
    expect(
      split.map(({ assembly, components }) => [
        assembly,
        components.map(({ part: piece, color: inColor, quantity }) => [piece, inColor, quantity]),
      ]),
    ).toEqual([
      [
        "973c27h01",
        [
          ["3814", null, 1],
          ["3818", WHITE, 1],
          ["3819", WHITE, 1],
          ["3820", YELLOW, 2],
        ],
      ],
      [
        "973c27h27",
        [
          ["3814", null, 1],
          ["3818", WHITE, 1],
          ["3819", WHITE, 1],
          ["3820", WHITE, 2],
        ],
      ],
    ]);
  });

  it("identifies a hips-and-legs assembly from its pinned Rebrickable name: hips in the line's own colour and both legs in the named colour, with the source line and the dump's hash, unverified", () => {
    expect(derive(["970c27"]).compositions).toEqual([
      {
        assembly: "970c27",
        components: [
          { part: "3815", color: null, quantity: 1 },
          { part: "3816", color: WHITE, quantity: 1 },
          { part: "3817", color: WHITE, quantity: 1 },
        ],
        source: {
          kind: "rebrickable-name",
          record: {
            part_num: "970c27",
            name: "Hips and White Legs",
            part_cat_id: MINIFIG_LOWER_BODY,
          },
          parts: PARTS_SHA,
          legs: { name: "White", id: WHITE },
          colors: COLORS_SHA,
        },
        status: "unverified",
      },
    ]);
  });

  it("decomposes an assembly through the LDraw shortcut it maps to: colour 16 takes the line's colour and an explicit colour maps to its Rebrickable colour", () => {
    expect(derive(["973c27h01pr0003"]).compositions).toEqual([
      {
        assembly: "973c27h01pr0003",
        components: [
          { part: "973p2a", color: null, quantity: 1 },
          { part: "3818", color: null, quantity: 1 },
          { part: "3819", color: null, quantity: 1 },
          { part: "3820", color: YELLOW, quantity: 2 },
        ],
        source: {
          kind: "ldraw-shortcut",
          file: "parts/76382p2a.dat",
          commit: LDRAW_COMMIT,
          archive: ARCHIVE_SHA,
        },
        status: "unverified",
      },
    ]);
  });

  it("reports and never guesses: names off the grammar, a colour name that isn't a Rebrickable colour, and a shortcut with a component that has no Rebrickable part; plain parts and one-part aliases aren't assemblies", () => {
    const derived = derive(["970c00", "970c99", "973c01h01pr0083", "3001", "3001-alias"]);
    expect(derived.compositions).toEqual([]);
    expect(derived.reported).toEqual([
      {
        assembly: "970c00",
        reason: `"Hips and Legs" doesn't fit "Hips and {Rebrickable colour} Legs"`,
      },
      {
        assembly: "970c99",
        reason: `"Glittery" in "Hips and Glittery Legs" names no single Rebrickable colour`,
      },
      {
        assembly: "973c01h01pr0083",
        reason: "LDraw shortcut 76382p83's component 973p83 has no Rebrickable part",
      },
    ]);
  });
});
