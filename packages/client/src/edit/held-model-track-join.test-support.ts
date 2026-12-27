import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { attachPose16, normalizeHeading16, pose16, rotateZeta16, ZETA16_ORDER } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { installTestLayoutNow, layoutConfig } from "../layout/layout-module.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const RUN_STRAIGHTS = 3;
const RAY_HEIGHT_LDU = 10_000;

type HeldItem = (editor: Editor) => Promise<string>;

interface HeldModel {
  readonly model: string;
  readonly item: HeldItem;
  readonly straight: string;
  readonly rot: number;
  readonly crowded: boolean;
}

function usersFile(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test (a user's file written at test time from official parts)",
      ...lines,
      "",
    ].join("\n"),
  );
}

const WIDE_HALT = usersFile("my-wide-halt.ldr", [
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  ...[-240, -80, 80, 240].flatMap((x) => [
    `1 71 ${x} 0 -110 1 0 0 0 1 0 0 0 1 3460.dat`,
    `1 71 ${x} 0 -130 1 0 0 0 1 0 0 0 1 3460.dat`,
  ]),
]);

function usersImport(file: string, bytes: () => Promise<Uint8Array>): HeldItem {
  return async (editor) => {
    expect(await editor.importModelFile({ name: file, bytes: await bytes() })).toBe(true);
    await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${file} didn't import`);
    return item;
  };
}

export const wideHalt = usersImport("my-wide-halt.ldr", async () => WIDE_HALT);

export const twinLineYard = usersImport(
  "my-twin-line-yard.ldr",
  async () => new Uint8Array(await readFile(new URL("my-twin-line-yard.ldr", TEST_DATA))),
);

class DownAtTheOrigin extends RecordingBackend {
  override rayThrough(_ndcX?: number, _ndcY?: number, out?: Float64Array): void {
    out?.set([0, RAY_HEIGHT_LDU, 0, 0, -1, 0]);
  }
}

export async function heldBesideALaidRun({
  model,
  item: heldItem,
  straight,
  rot,
  crowded,
}: HeldModel) {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  installTestLayoutNow(container);
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new DownAtTheOrigin());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  await expectWhenNotified(editor, () =>
    expect(editor.snapshot().engine.layout.state).not.toBe("loading"),
  );
  const item = await heldItem(editor);
  await chosen(editor, item);
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  const trackWorld = container.get(TRACK_WORLD);
  const drawing = trackWorld.drawing();
  const carried = placeable ? trackWorld.modelTrack(placeable) : undefined;
  const end = carried?.openEnds[0];
  if (!placeable || !drawing || !carried || !end) {
    throw new Error(`${model} has no open end`);
  }
  const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
  const turnedEnd = pose16(rotateZeta16(end.pose.position, turn), turn + end.pose.heading);
  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const entry = catalogPieceOf(bundle, straight).connectors[0]?.pose;
  if (!entry) throw new Error(`${straight} has no entry connector`);
  const run = chainedPoses(
    bundle,
    attachPose16(entry, turnedEnd),
    Array.from({ length: RUN_STRAIGHTS }, () => straight),
  );
  const laid = crowded ? [...run, ...run.slice(0, 1)] : run;
  for (const [partId, placement] of laid) {
    const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
    drawing.applyTrack(
      drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, end.yPlates),
    );
  }
  trackWorld.ensureObstacles();
  editor.pointerMove(0, 0);
  return { container, editor, placeable };
}
