import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { WORLD_TRACK_FRAME, type PlacementHandle } from "@brr/domain";
import { STUD_LDU, ZETA16_ORDER, pose16, zeta16 } from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { PierGround } from "./pier-ground.ts";
import { pierKits } from "./pier-kit.ts";
import { PierSites, pierGeometry } from "./pier-sites.ts";
import type { Placeable } from "./placeable.ts";
import { PlacedChunks } from "./placed-chunks.ts";
import { RecordingPlanScene } from "./plan-scene.test-support.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const NINE_VOLT_STRAIGHT = "ldraw:74746";
const NINE_VOLT_CURVE = "ldraw:74747";
const BASEPLATE = "ldraw:3811@2";
const ROAD_PLATE = "ldraw:44336p04@72";
const BASEPLATE_LDU = 32 * STUD_LDU;
const HALF_BASEPLATE = BASEPLATE_LDU / 2;
const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const WINDOW_SEARCHES = 200;
const WARM_WINDOWS = 20;
const MEASURED_WINDOWS = 20;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const MY_PIER = `0 My viaduct pier
0 Name: my-viaduct-pier.ldr
0 Author: A Builder
1 15 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3020.dat
1 15 0 -16 0 1 0 0 0 1 0 0 0 1 3020.dat
`;
const MY_TILED_PIER = `0 My tiled pier
0 Name: my-tiled-pier.ldr
0 Author: A Builder
1 7 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat
1 7 0 -8 0 1 0 0 0 1 0 0 0 1 3068a.dat
`;

interface GroundHandle extends PlacementHandle {
  readonly placeable: Placeable;
}

async function groundOf(
  catalog: IPlaceableCatalog,
  plates: ReadonlyArray<readonly [string, number, number]>,
): Promise<PierGround> {
  const placed = new PlacedChunks(new RecordingBackend(), new RecordingPlanScene());
  const handles: GroundHandle[] = [];
  for (const [item, x, z] of plates) {
    const refId = catalog.itemRefId(item);
    if (refId === null) throw new Error(`${item} is not in the catalog`);
    const placeable = await catalog.load(refId);
    handles.push({
      chunkKey: 0,
      slot: handles.length,
      generation: 0,
      live: true,
      refId,
      colorId: 0,
      x,
      z,
      yPlates: 0,
      rot: 0,
      layer: 0,
      group: null,
      owner: null,
      name: null,
      placeable,
    });
  }
  placed.addAll(
    handles.map((handle) => ({ placement: { handle }, handle, placeable: handle.placeable })),
  );
  return new PierGround(placed);
}

async function importedPier(
  editor: IEditor,
  catalog: IPlaceableCatalog,
  name: string,
  text: string,
) {
  const bytes = new TextEncoder().encode(text);
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  const pier = catalog.placeables().find((candidate) => candidate?.id === item);
  if (!pier) throw new Error(`${name} is not in the catalog`);
  return pier;
}

it("searches a user's own pier's sites under raised 9V straights, and a user's own tile-topped pier's under raised 9V curves, ranking both by how much of each site stands on studs, without allocating: every window of kit lookups, site rankings with grounding and reads of every ranked site allocates nothing in either generation and runs no collection, even when V8 inlines nothing", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const catalog = container.get(PLACEABLE_CATALOG);
  const pier = await importedPier(editor, catalog, "my-viaduct-pier.ldr", MY_PIER);
  const tiled = await importedPier(editor, catalog, "my-tiled-pier.ldr", MY_TILED_PIER);
  const trackWorld = container.get(TRACK_WORLD);
  await vi.waitFor(() => expect(trackWorld.support()).not.toBeNull(), { timeout: 60_000 });
  const support = trackWorld.support();
  const parts = trackWorld.drawing()?.pieceParts() ?? [];
  const straight = parts.find((part) => part.piece.id === NINE_VOLT_STRAIGHT);
  const curve = parts.find((part) => part.piece.id === NINE_VOLT_CURVE);
  const geometry = pierGeometry(pier);
  if (!geometry || !support || !straight || !curve) {
    throw new Error("the pier, the 9V straight or the 9V curve is missing");
  }
  const kits = pierKits(
    (await container.get(PART_BUNDLE_LOADER).loadManifest("standard")).pierCourses,
  );
  const ground = await groundOf(catalog, [
    [BASEPLATE, -HALF_BASEPLATE, -HALF_BASEPLATE],
    [BASEPLATE, HALF_BASEPLATE, -HALF_BASEPLATE],
    [BASEPLATE, -HALF_BASEPLATE, HALF_BASEPLATE],
    [ROAD_PLATE, HALF_BASEPLATE, HALF_BASEPLATE],
  ]);
  ground.around(-2 * BASEPLATE_LDU, -2 * BASEPLATE_LDU, 2 * BASEPLATE_LDU, 2 * BASEPLATE_LDU);
  const pieces = [0, 1, 2, 3].flatMap((turn) =>
    [0, 7, -12].map((offset) => {
      const placement = pose16(
        zeta16([BigInt(offset), 0n, 0n, 0n, BigInt(-offset), 0n, 0n, 0n]),
        turn * QUARTER_TURN_STEPS,
      );
      return {
        cells: support.antiStudCells(straight.catalogIndex, straight.piece.partFrame, placement),
        points: support.antiStudPoints(
          curve.catalogIndex,
          curve.piece.partFrame,
          placement,
          WORLD_TRACK_FRAME,
        ),
        centreX: offset * STUD_LDU,
        centreZ: -offset * STUD_LDU + 0,
      };
    }),
  );
  const sites = new PierSites();
  const KIT = 0;
  const MATED = 1;
  const COVERED = 2;
  const seen = new Int32Array(3);
  let call = 0;
  const search = () => {
    const piece = pieces[call++ % pieces.length];
    if (!piece) return;
    const { cells, points, centreX, centreZ } = piece;
    seen[KIT] = Math.max(seen[KIT] ?? 0, sites.kitOf(kits, cells) + 1);
    const count = sites.rank(geometry, pier.box, cells, centreX, centreZ, ground.grounded);
    for (let rank = 0; rank < count; rank++) {
      if (sites.x(rank) + sites.z(rank) + sites.rot(rank) >= 0) {
        seen[MATED] = Math.max(seen[MATED] ?? 0, sites.mates(rank));
      }
    }
    const flat = sites.rankFlat(tiled.box, points, centreX, centreZ, ground.grounded);
    for (let rank = 0; rank < flat; rank++) {
      if (sites.x(rank) + sites.z(rank) + sites.rot(rank) >= 0) {
        seen[COVERED] = Math.max(seen[COVERED] ?? 0, sites.mates(rank));
      }
    }
  };

  const windows = allocationWindows(search, {
    windowCalls: WINDOW_SEARCHES,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });

  expect({
    windows,
    siteFound: (seen[MATED] ?? 0) > 0,
    flatSiteFound: (seen[COVERED] ?? 0) > 0,
    kitFound: (seen[KIT] ?? 0) > 0,
  }).toEqual({
    windows: Array.from({ length: MEASURED_WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
    siteFound: true,
    flatSiteFound: true,
    kitFound: true,
  });
}, 240_000);
