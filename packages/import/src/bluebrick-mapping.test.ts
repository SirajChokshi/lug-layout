import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { readFile } from "node:fs/promises";
import type { BlueBrickBrickLayer, BlueBrickMap } from "@brr/schema/bluebrick";
import { CrosswalkFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { expect, it } from "vitest";
import { BlueBrickPartMapper, MirrorPartResolver } from "./bluebrick-mapping.ts";
import { BrickCompiler } from "./brick-compiler.ts";
import { LdrawMirror, type FetchFunction, type MirrorSource } from "./ldraw-mirror.ts";
import { BricklinkPartsCrosswalk } from "./studio-mapping.ts";

const bundleRoot = new URL("../../../tools/asset-pipeline/dist/bundle/standard/", import.meta.url);
const pinnedLibrary = new URL("../../../.cache/ldraw/", import.meta.url);
const blueBrickFixtures = new URL("../../test-fixtures/bluebrick/", import.meta.url);
const HTTP_NOT_FOUND = 404;
const MAPPING_TIMEOUT_MS = 60_000;

interface Manifest {
  readonly source: MirrorSource;
  readonly compiler: { readonly file: string };
  readonly crosswalk: { readonly file: string };
  readonly colors: ReadonlyArray<{ readonly code: number }>;
  readonly models: ReadonlyArray<{ readonly name: string; readonly origin: string }>;
}

const pinnedMirror: FetchFunction = async (url) => {
  const path = /\/ldraw\/(?<path>.+)$/u.exec(url)?.groups?.["path"];
  if (path === undefined) return new Response(null, { status: HTTP_NOT_FOUND });
  return readFile(new URL(path, pinnedLibrary), "utf8").then(
    (text) => new Response(text),
    () => new Response(null, { status: HTTP_NOT_FOUND }),
  );
};

async function bundleJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(file, bundleRoot), "utf8"));
}

async function bundleMapper(): Promise<{ compiler: BrickCompiler; mapper: BlueBrickPartMapper }> {
  const manifest = (await bundleJson("manifest.json")) as Manifest;
  const compiler = new BrickCompiler(new WebAssembly.Module(await engineModuleBytes("compiler")));
  const crosswalk = decodedOrThrow(
    decode(CrosswalkFile, await bundleJson(manifest.crosswalk.file)),
    manifest.crosswalk.file,
  );
  const mapper = new BlueBrickPartMapper(
    new MirrorPartResolver(compiler, new LdrawMirror(manifest.source, pinnedMirror)),
    new BricklinkPartsCrosswalk(crosswalk.bricklinkParts),
    new Set(manifest.colors.map((color) => color.code)),
    new Set(manifest.models.filter((model) => model.origin === "omr").map((model) => model.name)),
    crosswalk.bluebrickParts ?? {},
  );
  return { compiler, mapper };
}

async function readFixture(compiler: BrickCompiler, file: string): Promise<BlueBrickMap> {
  const read = compiler.readBlueBrick(await readFile(new URL(file, blueBrickFixtures)));
  if (read.status !== "read") throw new Error(`${file}: ${read.message}`);
  return read.map;
}

function brickLayerOf(map: BlueBrickMap): BlueBrickBrickLayer {
  const layer = map.layers.find((candidate) => candidate.kind === "brick");
  if (layer?.kind !== "brick") throw new Error("the map has no brick layer");
  return layer;
}

function withItems(
  map: BlueBrickMap,
  parts: ReadonlyArray<string>,
  groupParts: ReadonlyArray<string>,
): BlueBrickMap {
  const layer = brickLayerOf(map);
  const [template] = layer.bricks;
  if (template === undefined) throw new Error("the brick layer has no brick");
  const bricks = parts.map((part) => ({ ...template, part, group: null, connections: [] }));
  const groups = groupParts.map((part, index) => ({ id: String(index + 1), part, parent: null }));
  return { ...map, layers: [{ ...layer, bricks, groups }] };
}

function ldrawPart(part: string, color: number, redirects: ReadonlyArray<string> = []) {
  return { kind: "part", part, color, via: "ldraw", redirects };
}

it(
  "maps a real show layout's ids to LDraw parts and colours and reports what isn't one",
  async () => {
    const { compiler, mapper } = await bundleMapper();
    const fordyce = await readFixture(compiler, "fordyce-2026.bbm");
    expect(await mapper.map(fordyce)).toEqual([
      { id: "2865.8", bricks: 440, groups: 0, outcome: ldrawPart("74746", 8, ["2865"]) },
      { id: "3811.19", bricks: 54, groups: 0, outcome: ldrawPart("3811", 19) },
      { id: "3811.2", bricks: 252, groups: 0, outcome: ldrawPart("3811", 2) },
      { id: "3811.4", bricks: 3, groups: 0, outcome: ldrawPart("3811", 4) },
      { id: "3857.0", bricks: 72, groups: 0, outcome: ldrawPart("3857", 0) },
      { id: "4186.7", bricks: 32, groups: 0, outcome: ldrawPart("4186", 7) },
      { id: "BT R104.8", bricks: 32, groups: 0, outcome: { kind: "notInLibrary" } },
      { id: "BT R120.8", bricks: 32, groups: 0, outcome: { kind: "notInLibrary" } },
      { id: "TABLE96X190", bricks: 23, groups: 0, outcome: { kind: "table" } },
    ]);
  },
  MAPPING_TIMEOUT_MS,
);

it(
  "reads each id of a synthetic map as an LDraw part, a BrickLink number, a set or a table, and reports every id it can't map",
  async () => {
    const { compiler, mapper } = await bundleMapper();
    const yard = await readFixture(compiler, "synthetic-yard.bbm");
    const synthetic = withItems(
      yard,
      [
        "3811.2",
        "3811.2",
        "2865.8",
        "63325.4",
        "44342PX2.2",
        "3464.7",
        "4093C.0",
        "60616.15",
        "2859.8",
        "2861.8",
        "2863.8",
        "3811.9999",
        "9VHALFCURVE.8",
        "TB CT R104BC.8",
        "TABLE96X96",
        "4532-1.SET",
        "4565-1.LOCO",
        "constructor.8",
      ],
      ["10014-1.SET", "YARD-LEAD.KIT"],
    );
    expect(await mapper.map(synthetic)).toEqual([
      {
        id: "10014-1.SET",
        bricks: 0,
        groups: 1,
        outcome: { kind: "model", model: "10014-1" },
      },
      {
        id: "2859.8",
        bricks: 1,
        groups: 0,
        outcome: { kind: "part", part: "75541-f1", color: 8, via: "alias", redirects: [] },
      },
      {
        id: "2861.8",
        bricks: 1,
        groups: 0,
        outcome: { kind: "part", part: "75542-f1", color: 8, via: "alias", redirects: [] },
      },
      {
        id: "2863.8",
        bricks: 1,
        groups: 0,
        outcome: { kind: "component", part: "2863" },
      },
      {
        id: "2865.8",
        bricks: 1,
        groups: 0,
        outcome: ldrawPart("74746", 8, ["2865"]),
      },
      {
        id: "3464.7",
        bricks: 1,
        groups: 0,
        outcome: { kind: "ambiguous", ldraw: "3464", bricklink: ["3464b"] },
      },
      {
        id: "3811.2",
        bricks: 2,
        groups: 0,
        outcome: ldrawPart("3811", 2),
      },
      {
        id: "3811.9999",
        bricks: 1,
        groups: 0,
        outcome: { kind: "unknownColor", part: "3811", color: 9999 },
      },
      {
        id: "4093C.0",
        bricks: 1,
        groups: 0,
        outcome: { kind: "ambiguous", ldraw: "4093c", bricklink: ["4093b"] },
      },
      {
        id: "44342PX2.2",
        bricks: 1,
        groups: 0,
        outcome: { kind: "part", part: "44342p02", color: 2, via: "bricklink", redirects: [] },
      },
      {
        id: "4532-1.SET",
        bricks: 1,
        groups: 0,
        outcome: { kind: "noModel" },
      },
      {
        id: "4565-1.LOCO",
        bricks: 1,
        groups: 0,
        outcome: { kind: "notAPart" },
      },
      {
        id: "60616.15",
        bricks: 1,
        groups: 0,
        outcome: { kind: "ambiguous", ldraw: null, bricklink: ["60616a", "60616b"] },
      },
      {
        id: "63325.4",
        bricks: 1,
        groups: 0,
        outcome: ldrawPart("2420", 4, ["63325"]),
      },
      {
        id: "9VHALFCURVE.8",
        bricks: 1,
        groups: 0,
        outcome: { kind: "notInLibrary" },
      },
      {
        id: "TABLE96X96",
        bricks: 1,
        groups: 0,
        outcome: { kind: "table" },
      },
      {
        id: "TB CT R104BC.8",
        bricks: 1,
        groups: 0,
        outcome: { kind: "notInLibrary" },
      },
      {
        id: "constructor.8",
        bricks: 1,
        groups: 0,
        outcome: { kind: "notInLibrary" },
      },
    ]);
  },
  MAPPING_TIMEOUT_MS,
);
