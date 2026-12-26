import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import type { TrackMove } from "@brr/domain";
import type { Pose16 } from "@brr/math";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { installTestLayoutNow, layoutConfig } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { AimedBackend } from "./aimed-backend.test-support.ts";
import { BundleDirectoryFetcher, NO_LOOK } from "./headless-editor.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";

const TRACK_SYSTEM = "ldraw:74746";
const SWITCH_ITEM = "track-piece:ldraw:75541-f2";
const SEAM_LDU = 800;
const STUD = 20;
const WARM_WINDOWS = 4;
const WINDOW_MOVES = 1_000;
const WINDOWS = 2;
const SWITCH_AT: readonly [number, number] = [-160, -200];
const BRANCH_REACH_LDU = 16 * STUD;
const MAIN_FROM_LDU = -24 * STUD;
const MAIN_TO_LDU = 56 * STUD;

afterEach(() => {
  vi.unstubAllGlobals();
});

it("hovers and drags a siding and a mainline beside a table seam, tables first, allocating nothing and collecting nothing", async () => {
  const backend = new AimedBackend();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  installTestLayoutNow(container);
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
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
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({
    minX: -4 * SEAM_LDU,
    minZ: -2 * SEAM_LDU,
    maxX: SEAM_LDU,
    maxZ: 2 * SEAM_LDU,
  });
  plans.drawTable({
    minX: SEAM_LDU,
    minZ: -2 * SEAM_LDU,
    maxX: 5 * SEAM_LDU,
    maxZ: 2 * SEAM_LDU,
  });
  expect(plans.tableRegions().length).toBeGreaterThan(0);
  editor.chooseItem(SWITCH_ITEM);
  backend.aim(...SWITCH_AT);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  const branch = editor.dump().trackEnds.find((end) => end.heading % 4 !== 0);
  if (!branch) throw new Error("the switch has no diverging leg");
  const ahead = Math.sign(branch.zLdu - SWITCH_AT[1]) || 1;
  const branchX = Math.round(branch.xLdu / STUD) * STUD;
  const branchZ = Math.round(branch.zLdu / STUD) * STUD;
  editor.chooseItem(trackToolId(TRACK_SYSTEM));
  const drawing = container.get(TRACK_WORLD).drawing();
  if (drawing === null) throw new Error("no track is drawn");
  drawing.aimTables(plans.tableRegions());
  const quiet = Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 }));
  const options = {
    windowCalls: WINDOW_MOVES,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
    confirmCalls: WINDOW_MOVES,
  };
  const inside = drawing as unknown as {
    ends: Pose16[];
    active: { outlines: { frames: { move: TrackMove }[] } };
    seamPrefix(start: Pose16, moves: ReadonlyArray<TrackMove>): number;
  };
  const siding = inside.ends.find((end) => end.heading % 4 !== 0);
  const mainline = inside.ends.find((end) => end.heading % 8 === 0);
  if (!siding || !mainline) throw new Error("the switch has no diverging leg and through end");
  const moves = inside.active.outlines.frames.slice(0, 3).map((frame) => frame.move);
  drawing.beginDrag(branchX, branchZ, branchX, branchZ);
  drawing.moveDrag(branchX, branchZ + ahead * BRANCH_REACH_LDU);
  const hovers = await allocationWindows(() => {
    inside.seamPrefix(siding, moves);
  }, options);
  const sidings = await allocationWindows(() => {
    inside.seamPrefix(siding, moves);
  }, options);
  drawing.cancelDrag();
  drawing.beginDrag(MAIN_FROM_LDU, SEAM_LDU, MAIN_FROM_LDU, SEAM_LDU);
  drawing.moveDrag(MAIN_TO_LDU, SEAM_LDU);
  const mainlines = await allocationWindows(() => {
    inside.seamPrefix(mainline, moves);
  }, options);
  drawing.cancelDrag();
  expect({
    siding: inside.seamPrefix(siding, moves) < moves.length,
    mainline: inside.seamPrefix(mainline, moves),
  }).toEqual({ siding: true, mainline: moves.length });
  expect({ hovers, sidings, mainlines }).toEqual({
    hovers: quiet,
    sidings: quiet,
    mainlines: quiet,
  });
}, 600_000);
