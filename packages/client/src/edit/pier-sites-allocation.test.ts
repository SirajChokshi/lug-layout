import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { STUD_LDU, ZETA16_ORDER, pose16, zeta16 } from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { pierKits } from "./pier-kit.ts";
import { PierSites, pierGeometry } from "./pier-sites.ts";

const NINE_VOLT_STRAIGHT = "ldraw:74746";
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

it("searches a user's own pier's sites under raised 9V straights without allocating: every window of kit lookups, site rankings and reads of every ranked site allocates nothing in either generation and runs no collection, even when V8 inlines nothing", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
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
  const bytes = new TextEncoder().encode(MY_PIER);
  expect(await editor.importModelFile({ name: "my-viaduct-pier.ldr", bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  const pier = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  const trackWorld = container.get(TRACK_WORLD);
  await vi.waitFor(() => expect(trackWorld.support()).not.toBeNull(), { timeout: 60_000 });
  const support = trackWorld.support();
  const straight = trackWorld
    .drawing()
    ?.pieceParts()
    .find((part) => part.piece.id === NINE_VOLT_STRAIGHT);
  const geometry = pier && pierGeometry(pier);
  if (!pier || !geometry || !support || !straight)
    throw new Error("the pier or the 9V straight is missing");
  const kits = pierKits(
    (await container.get(PART_BUNDLE_LOADER).loadManifest("standard")).pierCourses,
  );
  const pieces = [0, 1, 2, 3].flatMap((turn) =>
    [0, 7, -12].map((offset) => {
      const at = zeta16([BigInt(offset), 0n, 0n, 0n, BigInt(-offset), 0n, 0n, 0n]);
      const placement = pose16(at, turn * QUARTER_TURN_STEPS);
      return {
        cells: support.antiStudCells(straight.catalogIndex, straight.piece.partFrame, placement),
        centreX: offset * STUD_LDU,
        centreZ: -offset * STUD_LDU + 0,
      };
    }),
  );
  const sites = new PierSites();
  const KIT = 0;
  const MATED = 1;
  const seen = new Int32Array(2);
  let call = 0;
  const search = () => {
    const piece = pieces[call++ % pieces.length];
    if (!piece) return;
    seen[KIT] = Math.max(seen[KIT] ?? 0, sites.kitOf(kits, piece.cells) + 1);
    const count = sites.rank(geometry, pier.box, piece.cells, piece.centreX, piece.centreZ);
    for (let rank = 0; rank < count; rank++) {
      if (sites.x(rank) + sites.z(rank) + sites.rot(rank) >= 0) {
        seen[MATED] = Math.max(seen[MATED] ?? 0, sites.mates(rank));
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
    kitFound: (seen[KIT] ?? 0) > 0,
  }).toEqual({
    windows: Array.from({ length: MEASURED_WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
    siteFound: true,
    kitFound: true,
  });
}, 240_000);
