import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { toolHints } from "../commands/tool-hints.ts";
import { BASE_LAYER_ID } from "@brr/schema/world";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { layoutEngine, loopbackLayout } from "../layout/layout-module.test-support.ts";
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

type Ground = readonly [x: number, z: number];

afterEach(() => {
  vi.unstubAllGlobals();
});

function ownModel(name: string, lines: ReadonlyArray<string>): Uint8Array {
  const header = [`0 ${name}, a user's own model`, `0 Name: ${name}`, "0 Author: lug-layout test"];
  return new TextEncoder().encode([...header, ...lines, ""].join("\n"));
}

async function builder(outsidePart?: string) {
  vi.stubGlobal("requestAnimationFrame", () => 1);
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
  const loopback = loopbackLayout();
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
  const layers = container.get(LAYER_SERVICE);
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
    layers,
    importer: container.get(MODEL_IMPORTER),
    search: container.get(PLACEMENT_SEARCH),
  };
}

const PUMP = "my-fuel-pump.ldr";
const PUMPS: Ground = [100, 200];
const LOWER_PUMP: Ground = [86, 210];
const RIDES = "which comes along with the selection";
const CTRL_DRAG = "Ctrl- or Cmd-drag to move only what's selected";
const NEXT_TRAIN: Ground = [1440, 0];
const BRIDGE = "my-bridge.ldr";
const BRIDGE_LINES = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat"];
const PLATE_CORNER: Ground = [-200, -200];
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
  "moves two baseplates with the track laid on them and a user's train standing on it, and refuses one of them alone while the train also stands on the other's track",
  async () => {
    const { editor, imported, place, select, toggle, drag, lay, track } =
      await builder(WAGONS_ROOF);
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
    expect(one).toHaveProperty(
      "refusal",
      `${WAGONS_FILE} stands on this track piece, ${RIDES}, so moving it would leave the train off the rails. Select ${WAGONS_FILE} too to move them together, ${CTRL_DRAG}, or move it along the rails first.`,
    );
    expect(both).toMatchObject({ models: 2, riders: laid.length, trains: 1, refusal: null });
    expect(track()).not.toEqual(laid);
    expect(editor.snapshot().trains).toMatchObject([{ onRails: true }]);
    editor.undo(0);
    expect(track()).toEqual(laid);
  },
  TIMEOUT_MS,
);

it(
  "keeps a Ctrl- or Cmd-drag moving only the baseplate when another model's stud check lands during it",
  async () => {
    const { editor, backend, importer, place, select, built, standing } = await stackOnABaseplate();
    const checks = Promise.withResolvers<void>();
    const importText = importer.importText.bind(importer);
    vi.spyOn(importer, "importText").mockImplementation(async (name, text, lod, onPlaced) => {
      const result = await importText(name, text, lod);
      if (!result.bake) throw new Error(`${name} has nothing to place`);
      const { bake, report, studio: _studio, ...shape } = result;
      onPlaced?.({
        ...shape,
        bake,
        sections: report.sections,
        fileInstanceCount: report.instanceCount,
        refusedConnectorRecords: report.refusedConnectorRecords,
      });
      await checks.promise;
      return result;
    });
    const bytes = ownModel(BRIDGE, BRIDGE_LINES);
    const importing = editor.importModelFile({ name: BRIDGE, bytes });
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(1));
    await place(editor.snapshot().modelImport?.item ?? "", [PLATE_SPAN, 0]);
    select(PLATE_CORNER);
    backend.aim(...PLATE_CORNER);
    editor.selectDragStart(0, 0, true);
    backend.aim(...CLEAR_OF_IT);
    editor.selectDragMove(0, 0);
    const checking = toolHints(editor.snapshot()).title;
    checks.resolve();
    await importing;
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
    const checked = toolHints(editor.snapshot()).title;
    editor.selectDragEnd(0, 0, 0);

    expect({ checking, checked }).toEqual({ checking: "Moving 1 part", checked: "Moving 1 part" });
    expect(standing().filter((model) => !built.includes(model))).toHaveLength(2);
  },
  TIMEOUT_MS,
);

async function trainAcrossTwoBaseplates() {
  const scene = await builder(WAGONS_ROOF);
  const wagons = await scene.imported(WAGONS_FILE, await readFile(WAGONS));
  await scene.place(BASEPLATE, [0, 0]);
  await scene.place(BASEPLATE, [PLATE_SPAN, 0]);
  scene.lay([-960, 0], [320, 0]);
  const locked = scene.layers.create("Next door", "parts");
  if (!locked.ok) throw new Error("the layer wasn't created");
  scene.layers.setActiveLayer(locked.value);
  scene.lay([320, 0], [1600, 0]);
  scene.layers.setActiveLayer(BASE_LAYER_ID);
  await scene.place(wagons, [PLATE_SPAN / 2, 0]);
  return { ...scene, wagons, nextDoor: locked.value };
}

it(
  "gets a baseplate out from under a train that also stands on the next one's track, by each way the refusal names: with the train and the track under it, or alone on a Ctrl- or Cmd-drag",
  async () => {
    const { editor, select, toggle, drag, standing, track } = await trainAcrossTwoBaseplates();
    const built = { standing: standing(), track: track() };
    const trains = () => editor.snapshot().trains.map(({ onRails }) => onRails);
    select(PLATE_CORNER);
    const alone = drag(PLATE_CORNER, CLEAR_OF_IT, true).gesture;
    const left = { standing: standing(), track: track(), trains: trains() };
    editor.undo(0);
    toggle([PLATE_SPAN / 2, 0]);
    const together = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;
    const took = { standing: standing(), track: track(), trains: trains() };
    editor.undo(0);

    const plateMoved = ["ldraw:3811@2 0,800 y0", "ldraw:3811@2 640,0 y0"];
    expect(alone).toMatchObject({ models: 1, trains: 0, refusal: null });
    expect(left).toEqual({ standing: plateMoved, track: built.track, trains: [true] });
    expect(together).toMatchObject({ models: 1, riders: 5, trains: 1, refusal: null });
    expect(took).toMatchObject({ standing: plateMoved, trains: [true] });
    expect(built.track).toHaveLength(8);
    expect(built.track.filter((piece) => !took.track.includes(piece))).toHaveLength(5);
    expect({ standing: standing(), track: track() }).toEqual(built);
  },
  TIMEOUT_MS,
);

it(
  "names only the ways out that work when a train keeps a baseplate from moving: not the train with track on a locked layer under it, and not a Ctrl- or Cmd-drag that would leave a pump in the air",
  async () => {
    const { editor, imported, place, select, toggle, drag, layers, nextDoor, refusal } =
      await trainAcrossTwoBaseplates();
    const pump = await imported(PUMP, await readFile(FUEL_PUMP));
    await place(pump, PUMPS);
    await place(pump, PUMPS);
    const refused = () => {
      const { gesture } = drag(PLATE_CORNER, CLEAR_OF_IT);
      return gesture?.kind === "move" ? gesture.refusal : null;
    };
    select(PLATE_CORNER);
    editor.rotate(0, 1);
    const turned = refusal();
    toggle(LOWER_PUMP);
    const holdingPump = refused();
    layers.setLocked(nextDoor, true);
    const lockedToo = refused();
    select(PLATE_CORNER);
    const locked = refused();

    const stands = `${WAGONS_FILE} stands on this track piece, ${RIDES}`;
    const moving = `${stands}, so moving it would leave the train off the rails.`;
    expect(turned).toBe(
      `Can't turn to 90°. ${stands}, so turning it would leave the train off the rails. Select ${WAGONS_FILE} too to turn them together, or move it along the rails first.`,
    );
    expect(holdingPump).toBe(
      `${moving} Select ${WAGONS_FILE} too to move them together, or move it along the rails first.`,
    );
    expect(lockedToo).toBe(`${moving} Move ${WAGONS_FILE} along the rails first.`);
    expect(locked).toBe(`${moving} ${CTRL_DRAG}, or move ${WAGONS_FILE} along the rails first.`);
  },
  TIMEOUT_MS,
);

it(
  "names every train that has to come along with a baseplate, and none while track under one of them is locked",
  async () => {
    const { editor, wagons, place, lay, select, toggle, drag, layers } =
      await trainAcrossTwoBaseplates();
    const farther = layers.create("Farther along", "parts");
    if (!farther.ok) throw new Error("the layer wasn't created");
    layers.setActiveLayer(farther.value);
    lay([1600, 0], [2240, 0]);
    layers.setActiveLayer(BASE_LAYER_ID);
    await place(wagons, NEXT_TRAIN);
    select(PLATE_CORNER);
    const both = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;
    layers.setLocked(farther.value, true);
    const neither = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;
    layers.setLocked(farther.value, false);
    toggle([PLATE_SPAN / 2, 0]);
    toggle(NEXT_TRAIN);
    const together = drag(PLATE_CORNER, CLEAR_OF_IT).gesture;

    const stays = `${WAGONS_FILE} stands on this track piece, ${RIDES}, so moving it would leave the train off the rails.`;
    expect(both).toHaveProperty(
      "refusal",
      `${stays} Select 2 × ${WAGONS_FILE} too to move them together, ${CTRL_DRAG}, or move ${WAGONS_FILE} along the rails first.`,
    );
    expect(neither).toHaveProperty(
      "refusal",
      `${stays} ${CTRL_DRAG}, or move ${WAGONS_FILE} along the rails first.`,
    );
    expect(together).toMatchObject({ models: 1, trains: 2, refusal: null });
    expect(editor.snapshot().trains.map(({ onRails }) => onRails)).toEqual([true, true]);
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
