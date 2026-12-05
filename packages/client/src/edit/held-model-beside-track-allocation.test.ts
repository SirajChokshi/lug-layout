import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { measureSteady } from "@brr/config/allocation";
import { attachPose16 } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NO_LOOK,
} from "./headless-editor.test-support.ts";

const STRAIGHT = "ldraw:74746";
const RUN_STRAIGHTS = 3;
const EAST_HEADING = 0;
const WINDOW_CHECKS = 100;
const WARM_WINDOWS = 40;
const MAX_WINDOWS = 400;
const CANVAS = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;
const GANTRY_SIDING = new TextEncoder().encode(
  [
    "0 my-gantry-siding.ldr, a user's own model",
    "0 Name: my-gantry-siding.ldr",
    "0 Author: lug-layout test",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 4 160 -8 90 0 0 1 0 1 0 -1 0 0 3021.dat",
    "1 4 -190 -24 50 1 0 0 0 1 0 0 0 1 3004.dat",
    "",
  ].join("\n"),
);
const JOINING_THE_RUN = { x: 0, z: 0 };
const BRICK_ON_THE_FIRST_STRAIGHT = { x: 520, z: 20 };
const NO_SKIP = { moving: new Set<number>(), owners: new Set<number>() };

function steadyBytesPerCheck(check: () => boolean) {
  return measureSteady(check, {
    windowCalls: WINDOW_CHECKS,
    warmWindows: WARM_WINDOWS,
    maxWindows: MAX_WINDOWS,
  });
}

const NOTHING_PER_CHECK = { young: 0, old: 0 };

it("judges a held user's siding of official parts (one straight, a plate, a brick) against the laid run it joins, clear with its plate beside the rails and refused with its brick on them, through the editor's held-track check without allocating per check, with inlining off", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new HeadlessBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  await editor.start(CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  expect(await editor.importModelFile({ name: "my-gantry-siding.ldr", bytes: GANTRY_SIDING })).toBe(
    true,
  );
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item ?? null;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  const world = container.get(TRACK_WORLD);
  const drawing = world.drawing();
  const east = placeable
    ? world.modelTrack(placeable)?.openEnds.find((end) => end.pose.heading === EAST_HEADING)
    : undefined;
  if (!placeable || !drawing || !east) throw new Error("the siding has no open end facing east");

  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const entry = catalogPieceOf(bundle, STRAIGHT).connectors[0]?.pose;
  if (!entry) throw new Error(`${STRAIGHT} has no entry connector`);
  const run = chainedPoses(
    bundle,
    attachPose16(entry, east.pose),
    Array.from({ length: RUN_STRAIGHTS }, () => STRAIGHT),
  );
  for (const [partId, placement] of run) {
    const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
    drawing.applyTrack(
      drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, east.yPlates),
    );
  }
  world.ensureObstacles();
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await vi.waitFor(
    () => {
      const { detailedPartMeshes } = editor.snapshot().meshes;
      expect(detailedPartMeshes.loaded).toBe(detailedPartMeshes.wanted);
    },
    { timeout: 60_000 },
  );

  const held = { x: 0, z: 0 };
  const heldAt = ({ x, z }: { readonly x: number; readonly z: number }) => {
    held.x = x;
    held.z = z;
  };
  const heldCheck = (): boolean =>
    editor["modelTrackBlock"](placeable, held.x, held.z, 0, 0, NO_SKIP) === null;

  heldAt(JOINING_THE_RUN);
  const plateBesideTheRails = heldCheck();
  const plateBytes = steadyBytesPerCheck(heldCheck);
  heldAt(BRICK_ON_THE_FIRST_STRAIGHT);
  const brickOnTheRails = heldCheck();
  const brickBytes = steadyBytesPerCheck(heldCheck);

  expect({
    plateBesideTheRails: { clear: plateBesideTheRails, bytesPerCheck: plateBytes },
    brickOnTheRails: { clear: brickOnTheRails, bytesPerCheck: brickBytes },
  }).toEqual({
    plateBesideTheRails: { clear: true, bytesPerCheck: NOTHING_PER_CHECK },
    brickOnTheRails: { clear: false, bytesPerCheck: NOTHING_PER_CHECK },
  });
}, 240_000);
