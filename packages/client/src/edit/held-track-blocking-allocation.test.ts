import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { measureSteady } from "@brr/config/allocation";
import {
  attachPose16,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  STUD_LDU,
  ZETA16_ORDER,
} from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { Editor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const STRAIGHT = "ldraw:74746";
const RUN_STRAIGHTS = 3;
const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const SWEEP_STEPS = 24;
const WINDOW_SWEEPS = 40;
const WARM_WINDOWS = 60;
const MAX_WINDOWS = 400;
const MEASURING_BUDGET_MS = 120_000;
const FAR_STUDS = 200;
const RESTING_Y_PLATES = 0;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
const NOTHING_SKIPPED = { moving: NO_PLACEMENTS, owners: NO_PLACEMENTS };

const TURNED_SPUR = new TextEncoder().encode(
  [
    "0 A user's turned 9V spur",
    "0 Name: my-turned-spur.ldr",
    "0 Author: lug-layout test (a user's file written at test time from official parts)",
    "1 72 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 72 480 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 72 800 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 72 1116.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 74747.dat",
    "1 72 1404.456 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 74747.dat",
    "",
  ].join("\n"),
);

function testData(file: string): () => Promise<Uint8Array> {
  return async () => new Uint8Array(await readFile(new URL(file, TEST_DATA)));
}

const USERS_MODELS = [
  { file: "my-wagon-in-a-crane-yard.ldr", bytes: testData("my-wagon-in-a-crane-yard.ldr"), rot: 0 },
  { file: "my-twin-line-yard.ldr", bytes: testData("my-twin-line-yard.ldr"), rot: 1 },
  ...[0, 1, 2, 3].map((rot) => ({
    file: "my-turned-spur.ldr",
    bytes: async () => TURNED_SPUR,
    rot,
  })),
];

function steadyBytesPerCheck(check: () => void) {
  return measureSteady(check, {
    windowCalls: WINDOW_SWEEPS * (SWEEP_STEPS + 1),
    warmWindows: WARM_WINDOWS,
    maxWindows: MAX_WINDOWS,
    budgetMs: MEASURING_BUDGET_MS,
  });
}

it.each(USERS_MODELS)(
  "checks a user's $file, held at $rot quarter turns over a laid run it can join, for blocking track through the editor's own check, step after step, building nothing in either generation per check once its windows read steady and hold, with inlining off",
  async ({ file, bytes, rot }) => {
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
    expect(await editor.importModelFile({ name: file, bytes: await bytes() })).toBe(true);
    await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
    const item = editor.snapshot().modelImport?.item;
    const placeable = container
      .get(PLACEABLE_CATALOG)
      .placeables()
      .find((candidate) => candidate?.id === item);
    const trackWorld = container.get(TRACK_WORLD);
    const drawing = trackWorld.drawing();
    const end = placeable ? trackWorld.modelTrack(placeable)?.openEnds[0] : undefined;
    if (!placeable || !drawing || !end) throw new Error(`${file} has no open end`);
    const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
    const turnedEnd = pose16(rotateZeta16(end.pose.position, turn), turn + end.pose.heading);

    const bundle = await container
      .get(PART_BUNDLE_LOADER)
      .load("standard", (part) => part.role === "track");
    const entry = catalogPieceOf(bundle, STRAIGHT).connectors[0]?.pose;
    if (!entry) throw new Error(`${STRAIGHT} has no entry connector`);
    const run = chainedPoses(
      bundle,
      attachPose16(entry, turnedEnd),
      Array.from({ length: RUN_STRAIGHTS }, () => STRAIGHT),
    );
    for (const [partId, placement] of run) {
      const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
      drawing.applyTrack(
        drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, end.yPlates),
      );
    }

    let blocked = 0;
    let clear = 0;
    const sweepingFrom = (xStuds: number, zStuds: number) => {
      let step = 0;
      return () => {
        const x = (xStuds + (step % 5) - 2) * STUD_LDU;
        const z = (zStuds + (step % 3) - 1) * STUD_LDU;
        const block = editor["modelTrackBlock"](
          placeable,
          x,
          z,
          rot,
          RESTING_Y_PLATES,
          NOTHING_SKIPPED,
        );
        if (block === null) clear++;
        else blocked++;
        step = step === SWEEP_STEPS ? 0 : step + 1;
      };
    };

    expect({
      layoutModule: editor.snapshot().engine.layout.state,
      overTheRun: steadyBytesPerCheck(sweepingFrom(0, 0)),
      awayFromIt: steadyBytesPerCheck(sweepingFrom(FAR_STUDS, FAR_STUDS)),
      blockedSomewhere: blocked > 0,
      clearSomewhere: clear > 0,
    }).toEqual({
      layoutModule: "loaded",
      overTheRun: { young: 0, old: 0 },
      awayFromIt: { young: 0, old: 0 },
      blockedSomewhere: true,
      clearSomewhere: true,
    });
  },
  240_000,
);
