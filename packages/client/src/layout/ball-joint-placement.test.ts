import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { MateReport, type LatticePose } from "@brr/domain";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import { Container } from "inversify";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { FrozenTechnic } from "../connect/frozen-technic.ts";
import { partBoxes } from "../connect/part-boxes.ts";
import { FrozenVolumes } from "../connect/placeable-volumes.ts";
import { placementChoice, type PlacementBody } from "../connect/placement-search.ts";
import { StudSolids } from "../connect/stud-solids.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { PLAIN_NUMBER } from "../edit/numbered-name.ts";
import {
  declareOutsideParts,
  InThreadModelImporter,
} from "../import/in-thread-importer.test-support.ts";
import {
  CONNECTOR_TABLES,
  LAYOUT_KERNEL_INSTALLER,
  LAYOUT_KERNEL_LOADER,
  MODEL_IMPORTER,
  PLACEABLE_CATALOG,
  PLACEMENT_SEARCH,
  SNAP_SHAPES,
} from "../tokens.ts";
import { installTestLayoutKernel } from "./layout-module.test-support.ts";

const USER_FILES = new URL("../../../test-fixtures/user-files/", import.meta.url);
const HITCH_AT: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const SEATED: LatticePose = { x: 80, z: 20, yPlates: 0, rot: 0 };
const BESIDE: LatticePose = { x: 80, z: 0, yPlates: 0, rot: 0 };
const TABLE_Y_PLATES = 0;
const UPRIGHT_SEAT_PLATES = 8;

async function scene() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  container.rebind(MODEL_IMPORTER).toConstantValue(
    new InThreadModelImporter(loader, {
      read: (partId: string) => loader.readPartConnectors("standard", partId),
    }),
  );
  await installTestLayoutKernel(container);
  await container.get(LAYOUT_KERNEL_LOADER).load();
  const catalog = container.get(PLACEABLE_CATALOG);
  await catalog.start(await loader.loadIndex("standard"));
  const search = container.get(PLACEMENT_SEARCH);
  const bodyOf = async (name: string): Promise<PlacementBody> => {
    const bytes = new Uint8Array(await readFile(new URL(name, USER_FILES)));
    const outcome = await catalog.addImported({
      name,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      number: PLAIN_NUMBER,
    });
    if (outcome.kind === "checking") await outcome.checked;
    else if (outcome.kind !== "placeable") throw new Error(`${name} wasn't imported`);
    const ref = catalog.itemRefId(outcome.item.id);
    if (ref === null) throw new Error(`${name} has no placeable`);
    const placeable = await catalog.load(ref);
    const { tables } = await container.get(CONNECTOR_TABLES).load(placeable);
    const model = search.model(tables, placeable.partTransforms, [], []);
    const parts = catalog.parts();
    const kernel = container.get(LAYOUT_KERNEL_INSTALLER).kernel;
    const boxes = partBoxes(placeable.partBoxes, kernel);
    return {
      model,
      volumes: FrozenVolumes.ofPlaceable(placeable, kernel),
      boxes,
      technic: FrozenTechnic.ofParts(
        parts.map((part) => part.technic),
        placeable.partTransforms,
        boxes,
      ),
      studs: StudSolids.of({
        instances: placeable.partTransforms,
        parts,
        tables,
        primitiveBoxes: catalog.studPrimitiveBoxes(),
        model,
        kernel,
      }),
    };
  };
  return { search, shapes: container.get(SNAP_SHAPES), bodyOf };
}

it("seats a user's own trailer tongue on the ball joint of the user's own hitch, and not beside it, and inside one file pairs the socket only on the ball", async () => {
  declareOutsideParts("my-ball-hitch.ldr", ["ldraw:14417"]);
  declareOutsideParts("my-ball-trailer.ldr", ["ldraw:14418"]);
  declareOutsideParts("my-hitched-trailer.ldr", ["ldraw:14417", "ldraw:14418"]);
  declareOutsideParts("my-trailer-on-the-hitch-ball-line.ldr", ["ldraw:14417", "ldraw:14418"]);
  const { search, shapes, bodyOf } = await scene();
  const hitch = await bodyOf("my-ball-hitch.ldr");
  const trailer = await bodyOf("my-ball-trailer.ldr");
  search.add(1, hitch, HITCH_AT, "hitch");
  const report = new MateReport();
  const ballsAt = (pose: LatticePose) => {
    search.evaluate(trailer.model, pose, report);
    let balls = 0;
    for (let k = 0; k < report.count; k++) {
      const shape = report.shape[k] ?? 0;
      if (shapes.internedCode(shapes.firstSection(shape)) === COMPILER_WIRE.section.sphere) balls++;
    }
    const choice = placementChoice();
    search.check(trailer, pose, TABLE_Y_PLATES, choice);
    return { balls, accepted: choice.accepted };
  };

  expect(ballsAt(SEATED)).toEqual({ balls: 1, accepted: true });
  expect(ballsAt(BESIDE)).toEqual({ balls: 0, accepted: true });
  expect([
    Array.from(hitch.model.axis).filter((axis) => axis >= 6),
    Array.from(trailer.model.axis).filter((axis) => axis >= 6),
  ]).toEqual([[6], [7]]);
  expect(ballsAt({ x: 60, z: -20, yPlates: 0, rot: 1 })).toEqual({ balls: 1, accepted: true });

  const ownMates = hitch.model.internalMates + trailer.model.internalMates;
  const onTheBall = await bodyOf("my-hitched-trailer.ldr");
  const alongTheBallsLine = await bodyOf("my-trailer-on-the-hitch-ball-line.ldr");
  expect([
    onTheBall.model.internalMates - ownMates,
    alongTheBallsLine.model.internalMates - ownMates,
  ]).toEqual([1, 0]);
});

it("reports axis code 7 for a user's own upright CV joint socket when a turned male seats in it", async () => {
  declareOutsideParts("my-upright-cv-socket.mpd", ["ldraw:4192"]);
  declareOutsideParts("my-upright-cv-male.mpd", ["ldraw:77590"]);
  const { search, shapes, bodyOf } = await scene();
  const socket = await bodyOf("my-upright-cv-socket.mpd");
  const male = await bodyOf("my-upright-cv-male.mpd");
  search.add(1, socket, HITCH_AT, "socket");
  const report = new MateReport();
  const ballsAt = (pose: LatticePose) => {
    search.evaluate(male.model, pose, report);
    let balls = 0;
    for (let k = 0; k < report.count; k++) {
      const shape = report.shape[k] ?? 0;
      if (shapes.internedCode(shapes.firstSection(shape)) === COMPILER_WIRE.section.sphere) balls++;
    }
    const choice = placementChoice();
    search.check(male, pose, TABLE_Y_PLATES, choice);
    return { balls, accepted: choice.accepted };
  };

  expect(Array.from(socket.model.axis).filter((axis) => axis >= 6)).toEqual([7]);
  expect(
    [0, 1, 2, 3].map((rot) => ballsAt({ x: 0, z: 0, yPlates: UPRIGHT_SEAT_PLATES, rot })),
  ).toEqual([0, 1, 2, 3].map(() => ({ balls: 1, accepted: true })));
});

it("seats a trailer tongue on a ball joint whose plate is turned off the lattice", async () => {
  declareOutsideParts("my-angled-ball-hitch.ldr", ["ldraw:14417"]);
  declareOutsideParts("my-ball-trailer.ldr", ["ldraw:14418"]);
  const { search, shapes, bodyOf } = await scene();
  const hitch = await bodyOf("my-angled-ball-hitch.ldr");
  const trailer = await bodyOf("my-ball-trailer.ldr");
  search.add(1, hitch, HITCH_AT, "hitch");
  const report = new MateReport();
  search.evaluate(trailer.model, SEATED, report);
  let balls = 0;
  for (let k = 0; k < report.count; k++) {
    const shape = report.shape[k] ?? 0;
    if (shapes.internedCode(shapes.firstSection(shape)) === COMPILER_WIRE.section.sphere) balls++;
  }
  expect(balls).toBe(1);
});
