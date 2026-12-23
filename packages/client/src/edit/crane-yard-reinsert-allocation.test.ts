import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import type { LatticePose, ModelConnectors, WorldModel } from "@brr/domain";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { layoutConfig, sessionOf } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NO_LOOK,
} from "./headless-editor.test-support.ts";

const MY_CRANE_YARD = new URL(
  "../../../import/test-data/my-wagon-in-a-crane-yard.ldr",
  import.meta.url,
);
const CANVAS = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;
const OFF_THE_TABLE = -20_000;
const AS_DRAWN = { x: 0, z: 0, rot: 0 };
const TURNED_A_QUARTER = { x: 4000, z: 4000, rot: 1 };
const YARD_PIECES = 2;
const REINSERTS_PER_WINDOW = 1_000;
const WARM_WINDOWS = 5;
const MEASURED_WINDOWS = 10;
const QUIET_WINDOW = { young: 0, old: 0, collections: 0 };
const TIMEOUT_MS = 60_000;

interface Placing {
  readonly model: WorldModel | ModelConnectors;
  readonly pose: LatticePose;
  readonly owner: number;
}

function collectSetupGarbage(): void {
  globalThis.gc?.();
}

async function queueSettled(editor: IEditor): Promise<void> {
  while (editor.snapshot().queuedPlacement !== null) {
    await new Promise<void>((resolve) => {
      const stop = editor.subscribe(() => {
        stop();
        resolve();
      });
    });
  }
}

async function place(
  editor: IEditor,
  backend: HeadlessBackend,
  item: string,
  at: { readonly x: number; readonly z: number; readonly rot: number },
): Promise<void> {
  await chosen(editor, item);
  backend.aim(OFF_THE_TABLE, OFF_THE_TABLE);
  editor.pointerMove(0, 0);
  for (let turn = 0; turn < 4 && editor.snapshot().ghostRot !== at.rot; turn++) {
    editor.rotate(0, 1);
  }
  backend.aim(at.x, at.z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await queueSettled(editor);
}

it(
  "withdraws and reinserts a user's crane yard's own track pieces, as drawn and turned a quarter, through the editor's finder, as every drag of it does, without allocating once warm, each reinsert answering as the placed yards did",
  async () => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    const backend = new HeadlessBackend();
    const container = new Container();
    container.load(
      ...mainThreadModules({
        bundleBaseUrl: "unused",
        disclaimer: "unused",
        startSimWorker: () => new MessageChannel().port1,
        ...(await layoutConfig()),
      }),
    );
    container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
    container.rebind(SCENE_BACKEND).toConstantValue(backend);
    container
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
    const editor = container.get(EDITOR);
    await editor.start(CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
    await vi.waitFor(() => expect(editor.snapshot().engine.layout.state).toBe("loaded"));
    const { network, trackEnds: finder } = sessionOf(container).search;
    expect(
      await editor.importModelFile({
        name: "my-wagon-in-a-crane-yard.ldr",
        bytes: new Uint8Array(await readFile(MY_CRANE_YARD)),
      }),
    ).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const yard = editor.snapshot().modelImport?.item;
    if (!yard) throw new Error("the crane yard didn't import");

    const placings: Placing[] = [];
    const insert = finder.insert.bind(finder);
    const watched = vi.spyOn(finder, "insert").mockImplementation((model, pose, owner) => {
      if (model.trackPieces.count > 0) placings.push({ model, pose: { ...pose }, owner });
      insert(model, pose, owner);
    });
    await place(editor, backend, yard, AS_DRAWN);
    await place(editor, backend, yard, TURNED_A_QUARTER);
    watched.mockRestore();
    const placed = editor.dump().placements;
    const placedYards = placed.x
      .map((x, k) =>
        placings.findLast(
          ({ pose }) =>
            pose.x === x &&
            pose.z === placed.z[k] &&
            pose.yPlates === placed.yPlates[k] &&
            pose.rot === placed.rot[k],
        ),
      )
      .filter((placing): placing is Placing => placing !== undefined);

    const answers = () =>
      JSON.stringify([network.openEnds(), network.joins(), network.memberCount]);
    const placedAnswers = answers();
    let reinserts = 0;
    const withdrawAndReinsert = () => {
      const placing = placedYards[reinserts % placedYards.length];
      reinserts++;
      if (!placing) return;
      finder.withdraw(placing.model, placing.pose, placing.owner);
      finder.insert(placing.model, placing.pose, placing.owner);
    };
    collectSetupGarbage();
    const windows = allocationWindows(withdrawAndReinsert, {
      windowCalls: REINSERTS_PER_WINDOW,
      warmWindows: WARM_WINDOWS,
      windows: MEASURED_WINDOWS,
    });

    expect({
      rotations: placedYards.map(({ pose }) => pose.rot),
      joins: network.joins(),
      members: network.memberCount,
      windows,
      answersAsPlaced: answers() === placedAnswers,
    }).toEqual({
      rotations: [AS_DRAWN.rot, TURNED_A_QUARTER.rot],
      joins: 2 * (YARD_PIECES - 1),
      members: 2 * YARD_PIECES,
      windows: Array.from({ length: MEASURED_WINDOWS }, () => QUIET_WINDOW),
      answersAsPlaced: true,
    });
  },
  TIMEOUT_MS,
);
