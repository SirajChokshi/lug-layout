import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import type { CompilerFlexibleDonors } from "@brr/schema/bundle";
import { reasonOfError, type Reason } from "@brr/schema/outcome";
import { beforeAll, expect, it } from "vitest";
import { BrickCompiler, type ModelRead } from "./brick-compiler.ts";
import { mpdSections } from "./custom-parts.ts";
import { layoutParts, type LayoutPart } from "./layout-parts.ts";

const MATRIX_FLOATS = 12;
const TRANSLATION = [3, 7, 11] as const;
const NOT_MOVED = [0, 0, 0] as const;

const BLUEBRICK_STYLE_LAYOUT = [
  "0 FILE My Layout.ldr",
  "0 My layout",
  "0 Name: My Layout.ldr",
  "0 Author: lug-layout test",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -40 0 -40 1 0 0 0 1 0 0 0 1 tile.dat",
  "1 1 0 0 0 1 0 0 0 1 0 0 0 1 Grid.ldr",
  "1 16 80 0 0 0 0 1 0 1 0 -1 0 0 Station.ldr",
  "1 2 -80 -24 40 1 0 0 0 1 0 0 0 1 Shed.ldr",
  "0 MLCAD HIDE 1 1 0 0 0 1 0 0 0 1 0 0 0 1 Hidden.ldr",
  "1 2 0 0 -80 1 0 0 0 1 0 0 0 1 Shed.ldr",
  "0 FILE Station.ldr",
  "0 Station",
  "0 !LDRAW_ORG Unofficial_Model",
  "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 Roof.ldr",
  "1 14 20 0 20 1 0 0 0 1 0 0 0 1 tile.dat",
  "0 FILE Roof.ldr",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3039.dat",
  "0 FILE Shed.ldr",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 FILE Grid.ldr",
  "0 // Grid layer not implemented yet",
  "0 FILE Hidden.ldr",
  "1 0 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 FILE tile.dat",
  "0 Custom tile",
  "0 !LDRAW_ORG Unofficial_Part",
  "4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10",
  "0 FILE Unused.ldr",
  "1 0 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

let compiler: BrickCompiler;

beforeAll(async () => {
  compiler = new BrickCompiler(new WebAssembly.Module(await engineModuleBytes("compiler")));
});

function refusalOf(text: string): Reason | null {
  try {
    compiler.readModel(text);
  } catch (error: unknown) {
    return reasonOfError(error);
  }
  return null;
}

function drawnWhereAuthored({ text, moved }: LayoutPart): ReadonlyArray<string> {
  return refusalOf(text)?.code === "core:no-parts"
    ? []
    : drawnInstances(compiler.readModel(text), moved);
}

function drawnInstances(
  read: ModelRead,
  moved: LayoutPart["moved"] = NOT_MOVED,
): ReadonlyArray<string> {
  return Array.from(read.instancePart, (part, i) => {
    const matrix = read.instanceTransform.slice(i * MATRIX_FLOATS, (i + 1) * MATRIX_FLOATS);
    for (const [axis, at] of TRANSLATION.entries()) {
      matrix[at] = (matrix[at] ?? Number.NaN) + (moved[axis] ?? Number.NaN);
    }
    return `${read.parts[part]} ${read.instanceColor[i]} ${matrix.join(" ")}`;
  });
}

it("splits a layout into one file per top-level submodel line and one for the main model's own lines, each holding only the sections it reaches, so every instance the layout draws is drawn by exactly one of them, where it was authored", () => {
  const parts = layoutParts(compiler, "my-layout.mpd", BLUEBRICK_STYLE_LAYOUT);

  expect(
    parts.map(({ name, text, placedAt }) => ({
      name,
      sections: [...mpdSections(text).keys()],
      placedAt: placedAt && `${placedAt.position.join(" ")} ${placedAt.turn.join(" ")}`,
    })),
  ).toEqual([
    { name: "my-layout.mpd", sections: ["my layout.ldr", "tile.dat"], placedAt: null },
    {
      name: "Grid.ldr",
      sections: ["my layout.ldr", "grid.ldr"],
      placedAt: "0 0 0 1 0 0 0 1 0 0 0 1",
    },
    {
      name: "Station.ldr",
      sections: ["my layout.ldr", "station.ldr", "roof.ldr", "tile.dat"],
      placedAt: "80 0 0 0 0 1 0 1 0 -1 0 0",
    },
    {
      name: "Shed.ldr",
      sections: ["my layout.ldr", "shed.ldr"],
      placedAt: "-80 -24 40 1 0 0 0 1 0 0 0 1",
    },
    {
      name: "Shed.ldr",
      sections: ["my layout.ldr", "shed.ldr"],
      placedAt: "0 0 -80 1 0 0 0 1 0 0 0 1",
    },
  ]);
  expect(parts.flatMap(drawnWhereAuthored).toSorted()).toEqual(
    drawnInstances(compiler.readModel(BLUEBRICK_STYLE_LAYOUT)).toSorted(),
  );
  expect(refusalOf(parts[1]?.text ?? "")).toEqual({ code: "core:no-parts", subjects: [] });
});

it("keeps a file without submodels whole, as one part named after the file", () => {
  const plain = [
    "0 Two bricks",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");

  expect(layoutParts(compiler, "two-bricks.ldr", plain)).toEqual([
    { name: "two-bricks.ldr", text: plain, placedAt: null, moved: [0, 0, 0] },
  ]);
});

function redPart(x: number, name: string): string {
  return `1 4 ${x} 0 0 1 0 0 0 1 0 0 0 1 ${name}`;
}

it("gives every copy of a submodel one text, except where the copies differ in colour, turn or place on a stud", () => {
  const level = "1 0 0 0 1 0 0 0 1";
  const quarter = "0 0 -1 0 1 0 1 0 0";
  const copies = [
    [4, "0 0 0", level],
    [4, "40 0 -60", level],
    [4, "-1000 -240 7980", level],
    [4, "50.5 0 0", level],
    [4, "-9.5 -8 20", level],
    [4, "100 -4 0", level],
    [2, "120 0 0", level],
    [4, "140 0 0", quarter],
    [4, "160 0 200", quarter],
  ] as const;
  const layout = [
    "0 FILE Yard.ldr",
    ...copies.flatMap(([color, position, turn]) => [
      `1 ${color} ${position} ${turn} Tree.ldr`,
      "0 STEP",
    ]),
    "0 FILE Tree.ldr",
    "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 6 10 0 10.25 1 0 0 0 1 0 0 0 1 3062b.dat",
  ].join("\n");
  const parts = layoutParts(compiler, "yard.ldr", layout);
  const texts = [...new Set(parts.map(({ text }) => text))];

  expect(parts.map(({ text }) => texts.indexOf(text))).toEqual([0, 0, 0, 1, 1, 2, 3, 4, 4]);
  expect(parts.map(({ placedAt }) => placedAt?.position.join(" "))).toEqual(
    copies.map(([, position]) => position),
  );
  expect(parts.flatMap(drawnWhereAuthored)).toEqual(drawnInstances(compiler.readModel(layout)));
});

it("ignores what a file holds before its first FILE line and after NOFILE", () => {
  const parts = layoutParts(
    compiler,
    "mailed.mpd",
    [
      "Hi, here is my layout",
      "0 FILE Yard.ldr",
      redPart(0, "Shed.ldr"),
      redPart(80, "3001.dat"),
      "0 NOFILE",
      redPart(400, "3003.dat"),
      "0 FILE Shed.ldr",
      redPart(0, "3001.dat"),
      "0 NOFILE",
      redPart(800, "3003.dat"),
    ].join("\n"),
  );

  expect(
    parts.map(({ name, text }) => [name, drawnInstances(compiler.readModel(text)).length]),
  ).toEqual([
    ["mailed.mpd", 1],
    ["Shed.ldr", 1],
  ]);
});

it("keeps the parts a hose is drawn with in the file that holds the hose", () => {
  const at = "1 0 0 0 1 0 0 0 1";
  const layout = [
    "0 FILE Yard.ldr",
    redPart(0, "Pump.ldr"),
    "0 FILE Pump.ldr",
    redPart(0, "3001.dat"),
    redPart(40, "Hose.ldr"),
    "0 FILE Hose.ldr",
    "0 !LDCAD CONTENT [type=path] [looped=false]",
    `0 !LDCAD PATH_POINT [type=normal] [posOri=0 0 0 ${at}]`,
    `0 !LDCAD PATH_POINT [type=normal] [posOri=0 60 0 ${at}]`,
    "0 !LDCAD PATH_SKIN [donPart=My segment.dat]",
    `0 !LDCAD PATH_CAP [group=end] [posOri=0 60 0 ${at}] [part=My end.dat]`,
    "0 FILE My segment.dat",
    "4 16 -4 0 0 4 0 0 4 20 0 -4 20 0",
    "0 FILE My end.dat",
    "4 16 -4 0 -4 4 0 -4 4 0 4 -4 0 4",
  ].join("\n");

  const [pump, ...others] = layoutParts(compiler, "yard.mpd", layout);
  const text = pump?.text ?? "";

  expect(others).toEqual([]);
  expect(drawnInstances(compiler.readModel(text))).toHaveLength(3);
  expect(compiler.readModel(text)).toEqual(compiler.readModel(layout));
  expect([...mpdSections(text).keys()]).toEqual([...mpdSections(layout).keys()]);
});

const HOSE_DONORS = {
  donors: [
    {
      donor: "166.dat",
      donorY: [0, 1],
      pieces: [
        { part: "166.dat", placement: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], inverted: false },
      ],
      provenance: "LDraw library part 166.dat, measured along its Y",
      status: "unverified",
    },
  ],
  fallbackPrimitives: [],
  privateDonorPrefixes: [],
} satisfies CompilerFlexibleDonors;

it("keeps a bent hose with the file's own bricks once the compiler can rebuild hoses, as its reading of the whole file does", async () => {
  const hoses = new BrickCompiler(new WebAssembly.Module(await engineModuleBytes("compiler")));
  hoses.useFlexibleDonors(HOSE_DONORS);
  const layout = [
    "0 FILE Yard.ldr",
    redPart(0, "3001.dat"),
    redPart(100, "Hose.ldr"),
    redPart(200, "Shed.ldr"),
    "0 FILE Hose.ldr",
    "0 !LDCAD CONTENT [type=path] [addFallBack=default] [looped=false]",
    "0 !LDCAD PATH_POINT [type=bezier] [posOri=0 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=25] [nextCPDist=40] [prevYRoll=0] [nextYRoll=0]",
    "0 !LDCAD PATH_POINT [type=bezier] [posOri=120 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=40] [nextCPDist=25] [prevYRoll=0] [nextYRoll=0]",
    "0 !LDCAD PATH_SKIN [donCol=0] [donOri=1 0 0 0 1 0 0 0 1] [donPart=166.dat] [donYSize=100%] [donCen=absCen] [donPlace=deform]",
    "0 FILE Shed.ldr",
    redPart(0, "3003.dat"),
  ].join("\n");

  expect(hoses.readModel(layout).inlineParts.map(({ inline }) => inline)).toEqual(["hose.ldr"]);
  expect(
    layoutParts(hoses, "yard.ldr", layout).map(({ name, text }) => [
      name,
      [...mpdSections(text).keys()],
    ]),
  ).toEqual([
    ["yard.ldr", ["yard.ldr", "hose.ldr"]],
    ["Shed.ldr", ["yard.ldr", "shed.ldr"]],
  ]);
});
