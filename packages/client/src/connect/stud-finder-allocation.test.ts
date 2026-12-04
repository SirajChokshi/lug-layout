import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { LatticeStudFinder, MateReport, type LatticePose, type ModelConnectors } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { Container } from "inversify";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { PLAIN_NUMBER } from "../edit/numbered-name.ts";
import { youngAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import {
  CONNECTOR_TABLES,
  MODEL_IMPORTER,
  PLACEABLE_CATALOG,
  PLACEMENT_SEARCH,
  SNAP_MATING,
} from "../tokens.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const BASEPLATE = "ldraw:3811@2";
const MY_SIXTEEN_BY_SIXTEEN_PLATE = [
  "1 71 0 0 -80 1 0 0 0 1 0 0 0 1 92438.dat",
  "1 71 0 0 80 1 0 0 0 1 0 0 0 1 92438.dat",
];
const STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE = 256;
const ON_THE_ORIGIN: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const HELD_POSES: ReadonlyArray<LatticePose> = [ON_THE_ORIGIN, { ...ON_THE_ORIGIN, x: STUD_LDU }];
const MATE_REPORTS_PER_HELD_MOVE = 2;
const WARM_MOVES = 4000;
const WINDOW_MOVES = 2000;
const WINDOWS = 5;
const BASEPLATE_OWNER = 0;
const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];

const fetcher: IAssetFetcher = {
  async bytes(path) {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  },
  text: (path) => readFile(new URL(path, bundleRoot), "utf8"),
};

function usersFile(name: string, lines: ReadonlyArray<string>) {
  const text = [`0 ${name}`, `0 Name: ${name}`, "0 Author: Brick Railroad tests", ...lines, ""];
  const bytes = new TextEncoder().encode(text.join("\n"));
  return {
    name,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    number: PLAIN_NUMBER,
  };
}

function median(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

it("finds the 256 studs a user's own 16 x 16 plate, two 8 x 16 plates side by side, takes on a 3811 without allocating on held moves, with inlining off: a held move's stud count and mate reports allocate 0 bytes", async () => {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  const loader = container.get(PART_BUNDLE_LOADER);
  const bundleRecords = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(loader, bundleRecords));
  const catalog = container.get(PLACEABLE_CATALOG);
  await catalog.start(await loader.loadIndex("standard"));
  const outcome = await catalog.addImported(
    usersFile("my-16x16-plate.ldr", MY_SIXTEEN_BY_SIXTEEN_PLATE),
  );
  if (outcome.kind === "checking") await outcome.checked;
  if (outcome.kind !== "checking" && outcome.kind !== "placeable") {
    throw new Error(`my-16x16-plate.ldr was not imported: ${outcome.kind}`);
  }
  const connectorTables = container.get(CONNECTOR_TABLES);
  const search = container.get(PLACEMENT_SEARCH);
  const connectors = async (item: string): Promise<ModelConnectors> => {
    const placeable = await catalog.load(catalog.itemRefId(item) ?? -1);
    const { tables } = await connectorTables.load(placeable);
    return search.model(tables, placeable.partTransforms, []);
  };
  const plate = await connectors(outcome.item.id);
  const finder = new LatticeStudFinder(container.get(SNAP_MATING));
  finder.insert(await connectors(BASEPLATE), ON_THE_ORIGIN, BASEPLATE_OWNER);
  const report = new MateReport();
  let studs = 0;
  const heldMoves = (moves: number) => {
    for (let m = 0; m < moves; m++) {
      const pose = HELD_POSES[m % HELD_POSES.length] ?? ON_THE_ORIGIN;
      studs = finder.count(plate, pose);
      for (let r = 0; r < MATE_REPORTS_PER_HELD_MOVE; r++) {
        report.clear();
        finder.mates(plate, pose, report);
      }
    }
  };
  heldMoves(WARM_MOVES);
  const moved: number[] = [];
  const idle: number[] = [];
  for (let w = 0; w < WINDOWS; w++) {
    collect();
    moved.push(youngAllocatedBy(() => heldMoves(WINDOW_MOVES)).bytes);
    collect();
    idle.push(youngAllocatedBy(() => heldMoves(0)).bytes);
  }
  const bytesPerHeldMove = Math.round((median(moved) - median(idle)) / WINDOW_MOVES);

  expect({ bytesPerHeldMove, studs, mates: report.count }).toEqual({
    bytesPerHeldMove: 0,
    studs: STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE,
    mates: STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE,
  });
}, 240_000);
