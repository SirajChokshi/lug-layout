import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { WORLD_TRACK_FRAME } from "@brr/domain";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { installTestLayoutNow, layoutConfig } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { AimedBackend } from "./aimed-backend.test-support.ts";
import { BundleDirectoryFetcher, NO_LOOK } from "./headless-editor.test-support.ts";
import { POSE16_IDENTITY, pose16, zeta16, type Pose16 } from "@brr/math";
import { trackToolId } from "./track-edit-session.ts";
import type { PlanPieceSource } from "./track-drawing.ts";

const TRACK_SYSTEM = "ldraw:74746";
const TABLES = 10;
const TABLE_MM = 3000;
const ROWS = 40;
const ROW_LDU = 180;
const FIRST_LDU = 200;
const LAST_LDU = 74000;
const LEAST_PIECES = 1000;
const WARM_UP_WINDOWS = 2;
const WINDOW_MOVES = 2000;
const WINDOWS = 2;
const SHIFT_STUDS = [0, 1] as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

it("checks a moved selection of over a thousand laid track pieces against its tables, move after move, allocating nothing and collecting nothing", async () => {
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
  const planId = plans.createPlan({
    name: "Ten tables",
    roomWidthMm: TABLES * TABLE_MM,
    roomDepthMm: TABLE_MM,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (let t = 0; t < TABLES; t++) {
    plans.addTable(planId, {
      name: `Table ${t + 1}`,
      rect: { x: t * TABLE_MM, z: 0, width: TABLE_MM, depth: TABLE_MM },
      heightMm: 750,
    });
  }
  editor.chooseItem(trackToolId(TRACK_SYSTEM));
  for (let row = 0; row < ROWS && editor.dump().laidTrack.length < LEAST_PIECES; row++) {
    const z = FIRST_LDU + row * ROW_LDU;
    backend.aim(FIRST_LDU, z);
    editor.pointerMove(0, 0);
    expect(editor.dragStart(0, 0)).toBe(true);
    backend.aim(LAST_LDU, z);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
  }
  editor.chooseItem(null);
  const drawing = container.get(TRACK_WORLD).drawing();
  if (drawing === null) throw new Error("no track is drawn");
  const layout = drawing.playTrack().layout;
  const laid = drawing.laidMembers();
  expect(laid.length).toBeGreaterThanOrEqual(LEAST_PIECES);
  const catalogs = Int32Array.from(laid, (member) => layout.piece(member.piece));
  const sources: PlanPieceSource[] = SHIFT_STUDS.map((by) => {
    const poses: Pose16[] = laid.map(({ placement }) => {
      const at = [...placement.position];
      at[0] = (at[0] ?? 0n) + BigInt(by);
      return pose16(zeta16(at), placement.heading);
    });
    return {
      catalogIndex: (index) => catalogs[index] ?? 0,
      pose: (index) => poses[index] ?? POSE16_IDENTITY,
      offset: () => WORLD_TRACK_FRAME,
    };
  });
  const regions = plans.tableRegions();
  let move = 0;
  const windows = await allocationWindows(
    () => {
      move++;
      const source = sources[move & 1];
      if (source !== undefined) drawing.movedPlanFindings(laid.length, source, regions);
    },
    {
      windowCalls: WINDOW_MOVES,
      warmWindows: WARM_UP_WINDOWS,
      windows: WINDOWS,
      confirmCalls: WINDOW_MOVES,
    },
  );
  expect(windows).toEqual(
    Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
  );
}, 600_000);
