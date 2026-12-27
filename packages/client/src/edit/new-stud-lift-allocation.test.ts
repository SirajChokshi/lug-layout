import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { allocationSession } from "@brr/config/allocation";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ISceneBackend,
  type LookSettings,
  type RebaseEvent,
} from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { placeAt } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { PlacementHover } from "./placement-hover.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const RAY_HEIGHT_LDU = 10_000;
const BASEPLATE = "ldraw:3811@2";
const MY_MODULE_FILE = "my-module.ldr";
const TABLE_QUARTERS = [
  [-320, -320],
  [320, -320],
  [-320, 320],
  [320, 320],
] as const;
const OFF_THE_PLATE_SEAMS_LDU = 100;
const BARE_TABLE_LDU = 4000;
const NEW_STUD_DX = [0, 20, 20, 0, -20, -20, -20, 0, 20];
const NEW_STUD_DZ = [0, 0, 20, 20, 20, 0, -20, -20, -20];
const NEW_STUD_WINDOWS = 5;
const NEW_STUD_WARM_WINDOWS = 12;
const NEW_STUD_SETTLING_WINDOWS = 64;
const NEW_STUD_WINDOW_MOVES = 450;
const NEW_STUD_BUDGET_MS = 180_000;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class AimedBackend implements ISceneBackend {
  private aimX = 0;
  private aimZ = 0;
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      look: NO_LOOK,
      shadows: false,
    };
  }
  setPalette(): void {}
  setHoverBoxes(): void {}
  setShadows(): void {}
  setEnvelope(): void {}
  addParts(): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(): void {}
  deleteChunk(): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setGround(): void {}
  setPlanOverlays(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setVersionGuides(): void {}
  placeFitGhost(): void {}
  setNoteShapes(): void {}
  projectToNdc(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(_ndcX: number, _ndcY: number, out: Float64Array): void {
    out[0] = this.aimX;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(0, 0, out);
  }
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  forceTier(): void {}
  setFarModel(): void {}
}

async function startEditor() {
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
  return { editor, backend };
}

function myModuleOnItsOwnBaseplate(): Uint8Array {
  return new TextEncoder().encode(
    [
      "0 My module on its own baseplate",
      `0 Name: ${MY_MODULE_FILE}`,
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
      "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
    ].join("\n"),
  );
}

async function importUserFile(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

function unsettled(placement: PlacementHover | null | undefined): boolean {
  return placement?.settled === false || placement?.turnSettled === false;
}

function settledAtEnd(values: ReadonlyArray<number>): boolean {
  if (values.length < NEW_STUD_WINDOWS) return false;
  const last = values.length - 1;
  for (let back = 1; back < NEW_STUD_WINDOWS; back++) {
    if (values[last - back] !== values[last]) return false;
  }
  return true;
}

type MoveTally = { unsettled: number; liftedPerMove: number };

function distinctTallies(tallies: ReadonlyArray<MoveTally>): MoveTally[] {
  const distinct: MoveTally[] = [];
  for (const tally of tallies) {
    const seen = distinct.some(
      (kept) => kept.unsettled === tally.unsettled && kept.liftedPerMove === tally.liftedPerMove,
    );
    if (!seen) distinct.push(tally);
  }
  return distinct;
}

async function newStudLiftReading() {
  const { editor, backend } = await startEditor();
  for (const [x, z] of TABLE_QUARTERS) await placeAt(editor, backend, BASEPLATE, x, z);
  const module = await importUserFile(editor, MY_MODULE_FILE, myModuleOnItsOwnBaseplate());
  await chosen(editor, module);
  const counted = { moves: 0, unsettled: 0, liftedPlates: 0 };
  const site = { x: 0, z: 0, move: 0 };
  const session = allocationSession(
    () => {
      const step = site.move++ % NEW_STUD_DX.length;
      backend.aim(site.x + (NEW_STUD_DX[step] ?? 0), site.z + (NEW_STUD_DZ[step] ?? 0));
      editor.pointerMove(0, 0);
      const placement = editor.snapshot().hover?.placement;
      counted.moves++;
      if (unsettled(placement)) counted.unsettled++;
      counted.liftedPlates += placement?.lifts.length ?? 0;
    },
    { windowCalls: NEW_STUD_WINDOW_MOVES, budgetMs: NEW_STUD_BUDGET_MS },
  );
  const movesAround = (x: number, z: number) => {
    site.x = x;
    site.z = z;
    site.move = 0;
    for (let move = 0; move < NEW_STUD_WINDOW_MOVES; move++) session.call();
  };
  const lifting: number[] = [];
  const bare: number[] = [];
  const liftTallies: MoveTally[] = [];
  const bareTallies: MoveTally[] = [];
  const tally = (x: number, z: number, bytes: number[], tallies: typeof liftTallies) => {
    counted.moves = 0;
    counted.unsettled = 0;
    counted.liftedPlates = 0;
    const stop = session.startAllocationWindow();
    movesAround(x, z);
    bytes.push(stop().young);
    tallies.push({
      unsettled: counted.unsettled,
      liftedPerMove: counted.liftedPlates / counted.moves,
    });
  };
  const clock = performance.now;
  const frozenAt = clock.call(performance);
  performance.now = () => frozenAt;
  try {
    for (let warm = 0; warm < NEW_STUD_WARM_WINDOWS; warm++) {
      movesAround(OFF_THE_PLATE_SEAMS_LDU, OFF_THE_PLATE_SEAMS_LDU);
      movesAround(BARE_TABLE_LDU, BARE_TABLE_LDU);
    }
    for (let window = 0; !settledAtEnd(lifting) || !settledAtEnd(bare); window++) {
      if (window === NEW_STUD_SETTLING_WINDOWS) {
        throw new Error(
          `no ${NEW_STUD_WINDOWS} windows in a row read the same over the plates and over the bare table: ${lifting.join(", ")} and ${bare.join(", ")}`,
        );
      }
      tally(OFF_THE_PLATE_SEAMS_LDU, OFF_THE_PLATE_SEAMS_LDU, lifting, liftTallies);
      tally(BARE_TABLE_LDU, BARE_TABLE_LDU, bare, bareTallies);
    }
  } finally {
    performance.now = clock;
  }
  const apart = ((lifting.at(-1) ?? 0) - (bare.at(-1) ?? 0)) / NEW_STUD_WINDOW_MOVES;
  return {
    layout: editor.snapshot().engine.layout.state,
    wholeBytesPerMoveOverBareTable: Math.max(0, Math.floor(apart)),
    overPlates: distinctTallies(liftTallies),
    overBareTable: distinctTallies(bareTallies),
  };
}

function settledReading() {
  return {
    layout: "loaded",
    wholeBytesPerMoveOverBareTable: 0,
    overPlates: [{ unsettled: 0, liftedPerMove: 4 }],
    overBareTable: [{ unsettled: 0, liftedPerMove: 0 }],
  };
}

it(
  "holds my own module on its own baseplate over a field of plates, lifting 4 of them at every new stud, without allocating more per pointer move than the same moves over the bare table, on the layout module",
  async () => {
    expect(await newStudLiftReading()).toEqual(settledReading());
  },
  NEW_STUD_BUDGET_MS + 60_000,
);
