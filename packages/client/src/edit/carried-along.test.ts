import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { toolHints } from "../commands/tool-hints.ts";
import { spokenText } from "../outcomes/outcome-text.ts";
import { BASE_LAYER_ID } from "@brr/schema/world";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import {
  layoutEngine,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import {
  EDITOR,
  LAYER_SERVICE,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  MODEL_IMPORTER,
  OUTCOMES,
  PLACEMENT_SEARCH,
} from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { ANY_SELECTION } from "./selection-filter.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NO_LOOK,
} from "./headless-editor.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";

const BASEPLATE = "ldraw:3811@2";
const ROAD_PLATE = "ldraw:71772@72";
const TRACK_ITEM_ID = trackToolId("ldraw:74746");
const STUD = 20;
const PLATE_SPAN = 640;
const TIMEOUT_MS = 180_000;
const CANVAS = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;
const FUEL_PUMP = new URL("../../../import/test-data/my-fuel-pump.ldr", import.meta.url);
const WAGONS_FILE = "my-container-and-tank-wagons.ldr";
const WAGONS_ROOF = "ldraw:3048a";
const WAGONS = new URL(
  "../../../import/test-data/my-container-and-tank-wagons.ldr",
  import.meta.url,
);

interface Workshop {
  readonly outsidePart?: string;
  readonly answersLater?: boolean;
}

type Ground = readonly [x: number, z: number];

afterEach(() => {
  vi.unstubAllGlobals();
});

function ownModel(name: string, lines: ReadonlyArray<string>): Uint8Array {
  const header = [`0 ${name}, a user's own model`, `0 Name: ${name}`, "0 Author: lug-layout test"];
  return new TextEncoder().encode([...header, ...lines, ""].join("\n"));
}

async function builder({ outsidePart, answersLater = false }: Workshop = {}) {
  let scheduled: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 1;
  });
  const backend = new HeadlessBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
    }),
  );
  const loopback = loopbackLayout(
    layoutKernelOf,
    answersLater ? () => messageChannelPorts({ count: 0 }) : undefined,
  );
  container.rebind(LAYOUT_WORKER).toConstantValue(loopback.start);
  container.rebind(LAYOUT_DRIVE).toConstantValue(loopback.drive);
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(
      new InThreadModelImporter(loader, servedConnectors(loader)).declaringOutsideParts(
        outsidePart ? [{ file: WAGONS_FILE, part: outsidePart }] : [],
      ),
    );
  const editor = container.get(EDITOR);
  await editor.start(CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });

  const names = new Map<string, string>();
  const imported = async (name: string, bytes: Uint8Array) => {
    expect(await editor.importModelFile({ name, bytes })).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${name} didn't import`);
    names.set(item, name);
    return item;
  };
  const place = async (item: string, [x, z]: Ground) => {
    await chosen(editor, item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    editor.chooseItem(null);
  };
  const select = ([x, z]: Ground) => {
    editor.chooseItem(null);
    backend.aim(x, z);
    editor.click(0, 0, 0);
    return selected();
  };
  const selected = () => (editor.snapshot().selection?.members ?? []).map((member) => member.item);
  const drag = (from: Ground, to: Ground, additive = false) => {
    backend.aim(...from);
    editor.selectDragStart(0, 0, additive);
    backend.aim(...to);
    editor.selectDragMove(0, 0);
    const { gesture } = editor.snapshot();
    const { title, hints } = toolHints(editor.snapshot());
    editor.selectDragEnd(0, 0, 0);
    return { gesture, title, hints };
  };
  const toggle = (at: Ground) => {
    backend.aim(...at);
    editor.toggleSelected(0, 0);
  };
  const lay = (from: Ground, to: Ground) => {
    editor.chooseItem(TRACK_ITEM_ID);
    backend.aim(...from);
    editor.dragStart(0, 0);
    for (let step = 1; step <= 8; step++) {
      backend.aim(
        from[0] + ((to[0] - from[0]) * step) / 8,
        from[1] + ((to[1] - from[1]) * step) / 8,
      );
      editor.dragMove(0, 0);
    }
    editor.dragEnd(0, 0, 0);
    editor.dropTrackEnd();
    editor.chooseItem(null);
  };
  const named = (item: string) => names.get(item) ?? item;
  const standing = () => {
    const { refs, placements } = editor.dump();
    return placements.refId
      .map(
        (ref, i) =>
          `${named(refs[ref] ?? "")} ${placements.x[i]},${placements.z[i]} y${placements.yPlates[i]}`,
      )
      .toSorted();
  };
  const track = () =>
    editor
      .dump()
      .laidTrack.map((piece) => JSON.stringify(piece))
      .toSorted();
  const refusal = () => editor.snapshot().selectionRefusal;
  const said = () => container.get(OUTCOMES).latest()?.text ?? null;
  const line = () => {
    const text = said();
    return text === null ? null : spokenText(text);
  };
  const layers = container.get(LAYER_SERVICE);
  const answered = (done: () => boolean) =>
    vi.waitFor(
      () => {
        const frame = scheduled;
        scheduled = null;
        frame?.(performance.now());
        expect(done()).toBe(true);
      },
      { timeout: 60_000, interval: 1 },
    );
  return {
    editor,
    backend,
    imported,
    place,
    select,
    selected,
    toggle,
    drag,
    lay,
    standing,
    track,
    refusal,
    said,
    line,
    layers,
    answered,
    search: container.get(PLACEMENT_SEARCH),
  };
}

const PUMP = "my-fuel-pump.ldr";
const BRIDGE = "my-bridge.ldr";
const BRIDGE_LINES = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat"];
const PLATE_CORNER: Ground = [-200, -200];
const FIVE_STUDS_OVER: Ground = [-200, -200 + 5 * STUD];
const CLEAR_OF_IT: Ground = [-200, 600];

async function stackOnABaseplate() {
  const scene = await builder();
  const pump = await scene.imported(PUMP, await readFile(FUEL_PUMP));
  await scene.place(BASEPLATE, [0, 0]);
  await scene.place(pump, [100, 100]);
  await scene.place(pump, [100, 100]);
  return { ...scene, pump, built: scene.standing() };
}

it(
  "nudges, turns and drags a baseplate together with a user's imported pumps stacked on it, keeps only the plate selected, says how many come, and takes each back in one undo",
  async () => {
    const { editor, select, selected, drag, standing, refusal, built } = await stackOnABaseplate();
    const alone = select(PLATE_CORNER);

    editor.moveSelectionBy(STUD, 0, 0);
    const nudged = { standing: standing(), selected: selected() };
    editor.undo(0);
    const undone = { standing: standing(), selected: selected() };
    editor.rotate(0, 1);
    const turned = { standing: standing(), selected: selected() };
    editor.undo(0);
    const { gesture, title, hints } = drag(PLATE_CORNER, CLEAR_OF_IT);
    const dragged = { standing: standing(), selected: selected() };
    editor.undo(0);

    expect(built).toEqual([
      "ldraw:3811@2 0,0 y0",
      "my-fuel-pump.ldr 100,100 y0",
      "my-fuel-pump.ldr 120,100 y9",
    ]);
    expect(nudged).toEqual({
      standing: [
        "ldraw:3811@2 20,0 y0",
        "my-fuel-pump.ldr 120,100 y0",
        "my-fuel-pump.ldr 140,100 y9",
      ],
      selected: alone,
    });
    expect(undone).toEqual({ standing: built, selected: alone });
    expect(turned).toEqual({
      standing: [
        "ldraw:3811@2 0,0 y0",
        "my-fuel-pump.ldr 100,-100 y0",
        "my-fuel-pump.ldr 100,-120 y9",
      ],
      selected: alone,
    });
    expect(gesture).toMatchObject({ kind: "move", models: 1, riders: 2, refusal: null });
    expect(title).toBe("Moving 1 part, +2 on it");
    expect(JSON.stringify(hints)).toContain("Ctrl- or Cmd-drag");
    expect(dragged).toEqual({
      standing: [
        "ldraw:3811@2 0,800 y0",
        "my-fuel-pump.ldr 100,900 y0",
        "my-fuel-pump.ldr 120,900 y9",
      ],
      selected: alone,
    });
    expect({ standing: standing(), refusal: refusal() }).toEqual({
      standing: built,
      refusal: null,
    });
  },
  TIMEOUT_MS,
);

it(
  "moves a baseplate alone on a Ctrl- or Cmd-drag, and says what a deleted baseplate left standing",
  async () => {
    const { editor, select, drag, standing, said } = await stackOnABaseplate();
    select(PLATE_CORNER);

    const { gesture } = drag(PLATE_CORNER, CLEAR_OF_IT, true);
    const dragged = standing();
    editor.undo(0);
    select(PLATE_CORNER);
    editor.deleteSelection(0);

    expect(gesture).toMatchObject({ kind: "move", models: 1 });
    expect(gesture).not.toHaveProperty("riders");
    expect(dragged).toEqual([
      "ldraw:3811@2 0,800 y0",
      "my-fuel-pump.ldr 100,100 y0",
      "my-fuel-pump.ldr 120,100 y9",
    ]);
    expect({ standing: standing(), detail: said()?.detail }).toEqual({
      standing: ["my-fuel-pump.ldr 100,100 y0", "my-fuel-pump.ldr 120,100 y9"],
      detail: "2 models were left standing there",
    });
  },
  TIMEOUT_MS,
);

it(
  "takes along a user's pump that only rests on the smooth middle of a road plate",
  async () => {
    const { editor, imported, place, select, standing, refusal } = await builder();
    const pump = await imported(PUMP, await readFile(FUEL_PUMP));
    await place(ROAD_PLATE, [0, 0]);
    await place(pump, [0, 0]);
    const built = standing();
    select([-100, 0]);
    editor.moveSelectionBy(0, STUD, 0);

    expect(built).toEqual(["ldraw:71772@72 0,0 y0", "my-fuel-pump.ldr 0,0 y1"]);
    expect({ standing: standing(), refusal: refusal() }).toEqual({
      standing: ["ldraw:71772@72 0,20 y0", "my-fuel-pump.ldr 0,20 y1"],
      refusal: null,
    });
  },
  TIMEOUT_MS,
);

it(
  "leaves behind what a second baseplate also holds, and what stands on a locked layer with everything on top of it",
  async () => {
    const { imported, place, select, drag, standing, layers, editor } = await builder();
    const pump = await imported(PUMP, await readFile(FUEL_PUMP));
    const bridge = await imported(BRIDGE, ownModel(BRIDGE, BRIDGE_LINES));
    await place(BASEPLATE, [0, 0]);
    await place(BASEPLATE, [PLATE_SPAN, 0]);
    await place(bridge, [PLATE_SPAN / 2, 0]);
    await place(pump, [PLATE_SPAN / 2, 0]);
    await place(pump, [0, 0]);
    select(PLATE_CORNER);
    const bridged = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;
    const shared = standing();
    editor.undo(0);

    const locked = layers.create("Locked", "parts");
    if (!locked.ok) throw new Error("the layer wasn't created");
    layers.setActiveLayer(locked.value);
    await place(pump, [100, 200]);
    layers.setActiveLayer(BASE_LAYER_ID);
    await place(pump, [100, 200]);
    layers.setLocked(locked.value, true);
    select(PLATE_CORNER);
    const overLocked = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;

    expect(bridged).toMatchObject({ models: 1, riders: 1, refusal: null });
    expect(shared).toEqual([
      "ldraw:3811@2 0,800 y0",
      "ldraw:3811@2 640,0 y0",
      "my-bridge.ldr 320,0 y0",
      "my-fuel-pump.ldr 0,800 y0",
      "my-fuel-pump.ldr 320,0 y1",
    ]);
    expect(overLocked).toMatchObject({ models: 1, riders: 1, refusal: null });
    expect(standing().filter((model) => model.startsWith(PUMP))).toEqual([
      "my-fuel-pump.ldr 0,800 y0",
      "my-fuel-pump.ldr 100,200 y0",
      "my-fuel-pump.ldr 120,200 y9",
      "my-fuel-pump.ldr 320,0 y1",
    ]);
  },
  TIMEOUT_MS,
);

it(
  "says which model a locked layer kept back when the baseplate under it is nudged, moved to a stud, turned or dragged, and takes it along with no such note once the layer is unlocked",
  async () => {
    const { editor, imported, place, select, drag, standing, line, layers } = await builder();
    const pump = await imported(PUMP, await readFile(FUEL_PUMP));
    await place(BASEPLATE, [0, 0]);
    const ada = layers.create("Ada", "parts");
    if (!ada.ok) throw new Error("the layer wasn't created");
    layers.setActiveLayer(ada.value);
    await place(pump, [100, 100]);
    layers.setActiveLayer(BASE_LAYER_ID);
    layers.setLocked(ada.value, true);
    const built = standing();
    select(PLATE_CORNER);

    editor.moveSelectionBy(STUD, 0, 0);
    const nudged = { standing: standing(), line: line() };
    editor.undo(0);
    editor.moveSelectionTo(0, 2, 0);
    const movedTo = { standing: standing(), line: line() };
    editor.undo(0);
    editor.rotate(0, 1);
    const turned = { standing: standing(), line: line() };
    editor.undo(0);
    drag(PLATE_CORNER, CLEAR_OF_IT);
    const dragged = { standing: standing(), line: line() };
    editor.undo(0);
    const undone = standing();
    layers.setLocked(ada.value, false);
    editor.moveSelectionBy(STUD, 0, 0);
    const unlocked = { standing: standing(), line: line() };

    const stayed = 'my-fuel-pump stayed where it was, because layer "Ada" is locked';
    expect(built).toEqual(["ldraw:3811@2 0,0 y0", "my-fuel-pump.ldr 100,100 y0"]);
    expect(nudged).toEqual({
      standing: ["ldraw:3811@2 20,0 y0", "my-fuel-pump.ldr 100,100 y0"],
      line: `Moved 3811 Baseplate 32 × 32, Green: ${stayed}`,
    });
    expect(movedTo).toEqual({
      standing: ["ldraw:3811@2 0,40 y0", "my-fuel-pump.ldr 100,100 y0"],
      line: `Moved 3811 Baseplate 32 × 32, Green: ${stayed}`,
    });
    expect(turned).toEqual({
      standing: ["ldraw:3811@2 0,0 y0", "my-fuel-pump.ldr 100,100 y0"],
      line: `Rotated 3811 Baseplate 32 × 32, Green: ${stayed}`,
    });
    expect(dragged).toEqual({
      standing: ["ldraw:3811@2 0,800 y0", "my-fuel-pump.ldr 100,100 y0"],
      line: `Moved 3811 Baseplate 32 × 32, Green: ${stayed}`,
    });
    expect(undone).toEqual(built);
    expect(unlocked).toEqual({
      standing: ["ldraw:3811@2 20,0 y0", "my-fuel-pump.ldr 120,100 y0"],
      line: "Moved 2 pieces",
    });
  },
  TIMEOUT_MS,
);

it.each([
  {
    edit: "nudged, and names the locked layer that keeps the model back",
    locked: true,
    run: (editor: IEditor) => editor.moveSelectionBy(STUD, 0, 0),
    standing: ["ldraw:3811@2 20,0 y0", "my-fuel-pump.ldr 100,100 y0"],
    line: 'Moved 3811 Baseplate 32 × 32, Green: my-fuel-pump stayed where it was, because layer "Ada" is locked',
  },
  {
    edit: "nudged, and takes the model along",
    locked: false,
    run: (editor: IEditor) => editor.moveSelectionBy(STUD, 0, 0),
    standing: ["ldraw:3811@2 20,0 y0", "my-fuel-pump.ldr 120,100 y0"],
    line: "Moved 2 pieces",
  },
  {
    edit: "deleted, and says the model is left standing",
    locked: false,
    run: (editor: IEditor) => editor.deleteSelection(0),
    standing: ["my-fuel-pump.ldr 100,100 y0"],
    line: "Deleted 3811 Baseplate 32 × 32, Green: my-fuel-pump was left standing there",
  },
])(
  "waits for the layout worker when a baseplate is edited the moment a user's model stands on it: it is $edit",
  async ({ locked, run, standing: left, line: told }) => {
    const { editor, backend, imported, standing, line, layers, answered } = await builder({
      answersLater: true,
    });
    const settled = () => !editor.layoutWaiting() && editor.snapshot().pendingItem === null;
    const pump = await imported(PUMP, await readFile(FUEL_PUMP));
    const ada = layers.create("Ada", "parts");
    if (!ada.ok) throw new Error("the layer wasn't created");
    const stand = async (item: string, [x, z]: Ground, count: number) => {
      await chosen(editor, item);
      await answered(settled);
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      await answered(settled);
      editor.click(0, 0, 0);
      await answered(() => standing().length === count);
    };
    layers.setActiveLayer(BASE_LAYER_ID);
    await stand(BASEPLATE, [0, 0], 1);
    await answered(settled);
    editor.chooseItem(null);
    editor.setSelectionFilter({ ...ANY_SELECTION, layer: BASE_LAYER_ID });
    layers.setActiveLayer(ada.value);
    await stand(pump, [100, 100], 2);
    editor.chooseItem(null);
    layers.setActiveLayer(BASE_LAYER_ID);
    layers.setLocked(ada.value, locked);

    editor.selectAll();
    run(editor);
    await answered(() => settled() && !editor.queuedEditsWaiting?.());

    expect({ standing: standing(), line: line() }).toEqual({ standing: left, line: told });
  },
  TIMEOUT_MS,
);

it(
  "counts what stands on a locked model with it, names no layer when two locks keep models back, names the layer of locked track, and adds nothing on a Ctrl- or Cmd-drag that leaves everything",
  async () => {
    const { editor, imported, place, select, drag, lay, track, said, layers } = await builder();
    const pump = await imported(PUMP, await readFile(FUEL_PUMP));
    await place(BASEPLATE, [0, 0]);
    const [ada, bo, rails] = ["Ada", "Bo", "Rails"].map((name) => {
      const made = layers.create(name, "parts");
      if (!made.ok) throw new Error(`layer ${name} wasn't created`);
      return made.value;
    });
    if (ada === undefined || bo === undefined || rails === undefined) {
      throw new Error("a layer is missing");
    }
    layers.setActiveLayer(ada);
    await place(pump, [100, 100]);
    layers.setActiveLayer(BASE_LAYER_ID);
    await place(pump, [100, 100]);
    layers.setActiveLayer(bo);
    await place(pump, [-100, 100]);
    layers.setActiveLayer(rails);
    lay([-160, -160], [160, -160]);
    layers.setActiveLayer(BASE_LAYER_ID);
    const laid = track();
    const nudgedWith = (locked: ReadonlyArray<number>) => {
      for (const layer of [ada, bo, rails]) layers.setLocked(layer, locked.includes(layer));
      select([-250, 250]);
      editor.moveSelectionBy(STUD, 0, 0);
      const told = { detail: said()?.detail, trackStayed: track().join() === laid.join() };
      editor.undo(0);
      return told;
    };

    const oneLock = nudgedWith([ada]);
    const twoLocks = nudgedWith([ada, bo]);
    const trackLock = nudgedWith([rails]);
    const noLock = nudgedWith([]);
    for (const layer of [ada, bo, rails]) layers.setLocked(layer, true);
    select([-250, 250]);
    drag([-250, 250], [-250, 1050], true);
    const alone = said()?.detail;

    expect(laid.length).toBeGreaterThan(0);
    expect(oneLock).toEqual({
      detail: '2 models stayed where they were, because layer "Ada" is locked',
      trackStayed: false,
    });
    expect(twoLocks).toEqual({
      detail: "3 models stayed where they were, because of locked layers",
      trackStayed: false,
    });
    expect(trackLock).toEqual({
      detail: 'a track piece stayed where it was, because layer "Rails" is locked',
      trackStayed: true,
    });
    expect(noLock).toEqual({ detail: null, trackStayed: false });
    expect(alone).toBeNull();
  },
  TIMEOUT_MS,
);

it(
  "moves two baseplates with the track laid on them and a user's train standing on it, and refuses one of them alone while the train also stands on the other's track",
  async () => {
    const { editor, imported, place, select, toggle, drag, lay, track } = await builder({
      outsidePart: WAGONS_ROOF,
    });
    const wagons = await imported(WAGONS_FILE, await readFile(WAGONS));
    await place(BASEPLATE, [0, 0]);
    await place(BASEPLATE, [PLATE_SPAN, 0]);
    lay([-320, 0], [960, 0]);
    await place(wagons, [PLATE_SPAN / 2, 0]);
    select(PLATE_CORNER);
    const one = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;
    const laid = track();
    toggle([PLATE_SPAN + 200, -200]);
    const both = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;

    expect(one).toMatchObject({ models: 1, riders: 2 });
    expect(one).toHaveProperty("refusal", expect.stringContaining(`Select ${WAGONS_FILE} too`));
    expect(both).toMatchObject({ models: 2, riders: laid.length, trains: 1, refusal: null });
    expect(track()).not.toEqual(laid);
    expect(editor.snapshot().trains).toMatchObject([{ onRails: true }]);
    editor.undo(0);
    expect(track()).toEqual(laid);
  },
  TIMEOUT_MS,
);

it(
  "takes along curves laid on a baseplate off its studs, and leaves track laid on the table beside it",
  async () => {
    const { place, select, drag, lay, track } = await builder();
    await place(BASEPLATE, [0, 0]);
    lay([-160, -160], [160, 160]);
    const onPlate = track();
    lay([400, -320], [400, 320]);
    const beside = track().filter((piece) => !onPlate.includes(piece));
    select([-250, 250]);
    const { gesture } = drag([-250, 250], [-250, 1050]);
    const after = track();

    expect(onPlate.length).toBeGreaterThan(0);
    expect(beside.length).toBeGreaterThan(0);
    expect(gesture).toMatchObject({ models: 1, riders: onPlate.length, refusal: null });
    expect(after.filter((piece) => beside.includes(piece))).toEqual(beside);
    expect(after.filter((piece) => onPlate.includes(piece))).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "starts a drag of a baseplate without withdrawing each model standing on it from the search in turn",
  async () => {
    const { editor, imported, place, select, search } = await builder();
    const brick = await imported("my-brick.ldr", ownModel("my-brick.ldr", BRIDGE_LINES));
    await place(BASEPLATE, [0, 0]);
    const withdrawn = vi.spyOn(search, "withdrawn");
    const withdrawnAtStart = () => {
      select(PLATE_CORNER);
      withdrawn.mockClear();
      editor.selectDragStart(0, 0, false);
      const { gesture } = editor.snapshot();
      const calls = withdrawn.mock.calls.length;
      editor.cancelGesture();
      return { calls, riders: gesture?.kind === "move" ? gesture.riders : null };
    };
    await place(brick, [-80, 0]);
    const one = withdrawnAtStart();
    for (const x of [0, 80, 160]) await place(brick, [x, 0]);
    const four = withdrawnAtStart();

    expect([one.riders, four.riders]).toEqual([1, 4]);
    expect(one.calls).toBeGreaterThan(0);
    expect(four.calls).toBe(one.calls);
  },
  TIMEOUT_MS,
);

it(
  "says a baseplate can be Ctrl-dragged out from under joined track when only that track stops a nudge, a typed move or a drag, says nothing of it when the baseplate itself doesn't fit, and moves it there alone when dragged that way",
  async () => {
    const { editor, place, select, drag, lay, standing, track, refusal, said } = await builder();
    await place(BASEPLATE, [0, 0]);
    await place(BASEPLATE, [PLATE_SPAN, 0]);
    lay([-320, 0], [960, 0]);
    const built = { standing: standing(), track: track() };
    const now = () => ({ standing: standing(), track: track() });
    select(PLATE_CORNER);

    editor.moveSelectionBy(0, STUD, 0);
    const nudged = { said: said(), refusal: refusal(), ...now() };
    editor.moveSelectionTo(0, 1, 0);
    const typed = { said: said(), ...now() };
    drag(PLATE_CORNER, FIVE_STUDS_OVER);
    const dragged = { said: said(), ...now() };
    editor.moveSelectionBy(STUD, 0, 0);
    const blockedItself = { said: said(), ...now() };
    drag(PLATE_CORNER, FIVE_STUDS_OVER, true);
    const alone = now();

    const detail =
      "Train Track 9V Straight #2: crosses the Train Track 9V Straight laid there · Ctrl- or Cmd-drag to leave what's on it";
    const refused = { said: { tone: "refused", headline: "Can't move", detail }, ...built };
    expect(built.track.length).toBeGreaterThan(2);
    expect(nudged).toEqual({ ...refused, refusal: `Can't move it there. ${detail}` });
    expect(typed).toEqual(refused);
    expect(dragged).toEqual(refused);
    expect(blockedItself).toEqual({
      said: {
        tone: "refused",
        headline: "Can't move",
        detail:
          "3811 Baseplate 32 × 32, Green: overlaps 3811 Baseplate 32 × 32, Green at stud 32, 0",
      },
      ...built,
    });
    expect(alone).toEqual({
      standing: ["ldraw:3811@2 0,100 y0", "ldraw:3811@2 640,0 y0"],
      track: built.track,
    });
  },
  TIMEOUT_MS,
);
