import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { reasonOfError, type Reason } from "@brr/schema/outcome";
import { beforeAll, expect, it } from "vitest";
import { BrickCompiler, type ModelRead } from "./brick-compiler.ts";
import { mpdSections } from "./custom-parts.ts";
import { layoutParts } from "./layout-parts.ts";

const MATRIX_FLOATS = 12;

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

function drawnOrNothing(text: string): ReadonlyArray<string> {
  return refusalOf(text)?.code === "core:no-parts" ? [] : drawnInstances(compiler.readModel(text));
}

function drawnInstances(read: ModelRead): ReadonlyArray<string> {
  return Array.from(read.instancePart, (part, i) => {
    const matrix = read.instanceTransform.subarray(i * MATRIX_FLOATS, (i + 1) * MATRIX_FLOATS);
    return `${read.parts[part]} ${read.instanceColor[i]} ${matrix.join(" ")}`;
  });
}

it("splits a layout into one file per top-level submodel line and one for the main model's own lines, each holding only the sections it reaches, so every instance the layout draws is drawn by exactly one of them, unchanged", () => {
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
  expect(parts.flatMap(({ text }) => drawnOrNothing(text)).toSorted()).toEqual(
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
    { name: "two-bricks.ldr", text: plain, placedAt: null },
  ]);
});

function redPart(x: number, name: string): string {
  return `1 4 ${x} 0 0 1 0 0 0 1 0 0 0 1 ${name}`;
}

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
