import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { attachPose16, zeta16Direction, zeta16ToStuds, STUD_LDU } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import {
  EDITOR,
  ENGINE_MODULE_SOURCES,
  MODEL_IMPORTER,
  PLACEABLE_CATALOG,
  TRACK_WORLD,
} from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const USERS_YARD = "my-twin-line-yard.ldr";
const STRAIGHT = "ldraw:74746";
const RUN_STRAIGHTS = 3;
const GRAB_STUDS_INSIDE_THE_END = 2;
const HELD_MOVES: ReadonlyArray<readonly [number, number]> = [
  [0, 16 * STUD_LDU],
  [STUD_LDU, 16 * STUD_LDU],
  [0, 0],
  [2 * STUD_LDU, 17 * STUD_LDU],
];
const WINDOW_CALLS = 100;
const WARM_WINDOWS = 400;
const WINDOWS = 20;
const TEST_TIMEOUT_MS = 240_000;
const NOTHING: HeapAllocation = { young: 0, old: 0, collections: 0 };

async function editorWithTheLayoutModule() {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const backend = new AimedBackend();
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  container
    .rebind(ENGINE_MODULE_SOURCES)
    .toConstantValue({ layout: { bytes: await engineModuleBytes("layout") }, compiler: null });
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  await vi.waitFor(() => expect(editor.snapshot().engine.layout.state).toBe("loaded"));
  return { container, editor, backend };
}

async function heldYardJoinedToALaidRun() {
  const { container, editor, backend } = await editorWithTheLayoutModule();
  const bytes = new Uint8Array(await readFile(new URL(USERS_YARD, TEST_DATA)));
  expect(await editor.importModelFile({ name: USERS_YARD, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item ?? null;
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await vi.waitFor(() => expect(editor.snapshot().queuedPlacement).toBe(null), { timeout: 60_000 });
  await chosen(editor, null);

  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  const trackWorld = container.get(TRACK_WORLD);
  const drawing = trackWorld.drawing();
  const end = placeable ? trackWorld.modelTrack(placeable)?.openEnds[0] : undefined;
  if (!drawing || !end) throw new Error(`${USERS_YARD} has no open end`);
  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const entry = catalogPieceOf(bundle, STRAIGHT).connectors[0]?.pose;
  if (!entry) throw new Error(`${STRAIGHT} has no entry connector`);
  const straights = Array.from({ length: RUN_STRAIGHTS }, () => STRAIGHT);
  for (const [partId, placement] of chainedPoses(
    bundle,
    attachPose16(entry, end.pose),
    straights,
  )) {
    const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
    drawing.applyTrack(
      drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, end.yPlates),
    );
  }
  trackWorld.ensureObstacles();

  const endStuds = zeta16ToStuds(end.pose.position);
  const outward = zeta16Direction(end.pose.heading);
  const grabX = Math.round(endStuds.x - GRAB_STUDS_INSIDE_THE_END * outward.x) * STUD_LDU;
  const grabZ = Math.round(endStuds.z - GRAB_STUDS_INSIDE_THE_END * outward.z) * STUD_LDU;
  backend.aim(grabX, grabZ);
  editor.click(0, 0, 0);
  editor.selectDragStart(0, 0, false);
  const placements = HELD_MOVES.map(([dx, dz]) => {
    backend.aim(grabX + dx, grabZ + dz);
    editor.pointerMove(0, 0);
    editor.selectDragMove(0, 0);
    const held = editor["gesture"];
    if (held?.kind !== "move" || !held.placement) throw new Error("the yard isn't held");
    const shown = editor.snapshot().gesture;
    return {
      held,
      placement: held.placement,
      opens: shown?.kind === "move" ? shown.opensJoins : null,
    };
  });
  return { editor, placements };
}

it(
  "counts the joins a held user's yard would open on every move without allocating, through the layout module, once warm, with inlining off",
  async () => {
    const { editor, placements } = await heldYardJoinedToALaidRun();
    let next = 0;
    let opened = 0;

    const windows = allocationWindows(
      () => {
        const move = placements[next] ?? placements[0];
        if (move) opened += editor["opensJoins"](move.held, move.placement);
        next = next + 1 === placements.length ? 0 : next + 1;
      },
      { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );

    expect({
      opensPerMove: placements.map(({ opens }) => opens),
      windows,
      openedEveryFourth: opened > 0,
    }).toEqual({
      opensPerMove: [1, 1, 0, 1],
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      openedEveryFourth: true,
    });
  },
  TEST_TIMEOUT_MS,
);
