import { STUD_LDU } from "@brr/math";
import type { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_FOCUS } from "../input/key-focus.ts";
import { spokenText } from "../outcomes/outcome-text.ts";
import {
  EDITOR_CAMERA,
  INPUT_CONTROLLER,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  OUTCOMES,
  SIM_WORKER_FACTORY,
  TRACK_WORLD,
} from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { TurnDirection } from "./turn.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const SECOND_LINE_LDU = 2000;
const FAR_FROM_ROADS_LDU = 6000;
const LOCOMOTIVE = "omr:10205-1";
const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function editorAnsweredByMessage(frames: FrameRequestCallback[] = []) {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const started = await startAimedEditor((bound: Container) => {
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  disposals.push(() => started.editor.dispose());
  return started;
}

type Started = Awaited<ReturnType<typeof editorAnsweredByMessage>>;

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

async function answeredBetweenFrames(
  editor: IEditor,
  frames: FrameRequestCallback[],
): Promise<void> {
  const until = performance.now() + 20_000;
  for (let quiet = 0; quiet < 12 && performance.now() < until; quiet++) {
    for (const frame of frames.splice(0)) frame(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 4));
    if (editor.layoutWaiting()) quiet = 0;
  }
  expect(editor.layoutWaiting()).toBe(false);
}

async function aimStraights({ editor, backend }: Started, z: number): Promise<void> {
  await chosen(editor, STRAIGHTS);
  backend.aim(-960, z);
  editor.pointerMove(0, 0);
  await answered(editor);
  editor.dragStart(0, 0);
  backend.aim(320, z);
  editor.dragMove(0, 0);
  await answered(editor);
}

async function layStraights(started: Started, z = 0): Promise<void> {
  await aimStraights(started, z);
  started.editor.dragEnd(0, 0, 0);
  await answered(started.editor);
}

it(
  "takes a crossing off the list once undo lifts the road laid over the track",
  async () => {
    const started = await editorAnsweredByMessage();
    const { editor, backend } = started;
    const road = await importUsersBricks(editor, "my-road.ldr", [
      "1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat",
    ]);
    const crossings = () => editor.snapshot().track?.crossings.length;
    await layStraights(started);
    editor.chooseItem(null);
    const laid = crossings();
    editor.setPlacementMode("precise");
    await placeAt(editor, backend, road, -480, 0);
    await answered(editor);
    const crossed = crossings();
    editor.undo(0);
    await answered(editor);
    const undone = crossings();
    editor.redo(0);
    await answered(editor);

    expect({ laid, crossed, undone, redone: crossings() }).toEqual({
      laid: 0,
      crossed: 1,
      undone: 0,
      redone: 1,
    });
  },
  TIMEOUT_MS,
);

it(
  "keeps every crossing and its ramps as they are when track is laid or deleted far from the roads or that is undone, and works out only the crossing whose track or road plate changed",
  async () => {
    const started = await editorAnsweredByMessage();
    const { editor, backend, container } = started;
    const road = await importUsersBricks(editor, "my-road.ldr", [
      "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
    ]);
    for (const z of [0, SECOND_LINE_LDU]) await layStraights(started, z);
    editor.setPlacementMode("precise");
    for (const z of [0, SECOND_LINE_LDU]) {
      await placeAt(editor, backend, road, -480, z);
      await answered(editor);
    }
    const world = container.get(TRACK_WORLD);
    const workedOutBy = async (act: () => void) => {
      const before = world.crossings();
      const candidates = new Set(before.map(({ crossing }) => crossing.candidates));
      const ramps = new Set(before.map((crossing) => crossing.ramps));
      act();
      await answered(editor);
      const after = world.crossings();
      return {
        tracks: after.map(({ crossing }) => crossing.tracks.length),
        crossings: after.filter(({ crossing }) => !candidates.has(crossing.candidates)).length,
        ramps: after.filter((crossing) => !ramps.has(crossing.ramps)).length,
      };
    };
    const select = async (x: number, z: number) => {
      await chosen(editor, null);
      backend.aim(x, z);
      editor.click(0, 0, 0);
      await answered(editor);
    };
    await aimStraights(started, FAR_FROM_ROADS_LDU);
    const laidFar = await workedOutBy(() => editor.dragEnd(0, 0, 0));
    await select(-320, FAR_FROM_ROADS_LDU);
    const deletedFar = await workedOutBy(() => editor.deleteSelection(0));
    const undoneFar = await workedOutBy(() => editor.undo(0));
    await select(-320, 0);
    const deletedOnRoad = await workedOutBy(() => editor.deleteSelection(0));
    const undoneOnRoad = await workedOutBy(() => editor.undo(0));
    await select(-480, SECOND_LINE_LDU + 200);
    const roadMoved = await workedOutBy(() => editor.moveSelectionBy(0, 640, 0));

    const kept = { tracks: [3, 3], crossings: 0, ramps: 0 };
    const one = { tracks: [3, 3], crossings: 1, ramps: 1 };
    expect({ laidFar, deletedFar, undoneFar, deletedOnRoad, undoneOnRoad, roadMoved }).toEqual({
      laidFar: kept,
      deletedFar: kept,
      undoneFar: kept,
      deletedOnRoad: { tracks: [1, 1, 3], crossings: 2, ramps: 2 },
      undoneOnRoad: one,
      roadMoved: one,
    });
  },
  TIMEOUT_MS,
);

it.each<{
  readonly press: string;
  readonly laid: number;
  readonly pressed: (editor: IEditor) => void;
}>([
  { press: "a ramp is picked", laid: 4, pressed: (editor) => editor.setTrackRampPlates(2) },
  { press: "piers are turned on", laid: 4, pressed: (editor) => editor.setTrackBuildPiers(true) },
  { press: "Smart track is turned off", laid: 4, pressed: (editor) => editor.setSmartTrack(false) },
  {
    press: "another brush is picked",
    laid: 0,
    pressed: (editor) => {
      for (const { brush } of editor.snapshot().trackBrushes) editor.chooseTrackBrush(brush);
    },
  },
])(
  "goes on when $press in the middle of a stroke the engine still checks",
  async ({ laid, pressed }) => {
    const { editor, backend } = await editorAnsweredByMessage();
    await chosen(editor, STRAIGHTS);
    editor.setTrackBuildPiers(false);
    backend.aim(-960, 0);
    editor.pointerMove(0, 0);
    await answered(editor);
    editor.dragStart(0, 0);
    backend.aim(320, 0);
    editor.dragMove(0, 0);
    pressed(editor);
    await answered(editor);
    editor.dragEnd(0, 0, 0);
    await answered(editor);

    expect(editor.dump().laidTrack.length).toBe(laid);
  },
  TIMEOUT_MS,
);

it.each<{ readonly presses: string; readonly turns: readonly TurnDirection[] }>([
  { presses: "R", turns: [1] },
  { presses: "R twice", turns: [1, 1] },
  { presses: "R and Shift+R", turns: [1, -1] },
])(
  "lays a road beside another the same way when $presses and the click come before the engine answers",
  async ({ turns }) => {
    const lay = async (waits: boolean) => {
      const frames: FrameRequestCallback[] = [];
      const { editor, backend } = await editorAnsweredByMessage(frames);
      const settled = () => answeredBetweenFrames(editor, frames);
      const road = await importUsersBricks(editor, "my-road.ldr", [
        "1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat",
      ]);
      await placeAt(editor, backend, road, 0, 0);
      await settled();
      await chosen(editor, road);
      backend.aim(40, 660);
      editor.pointerMove(0, 0);
      if (waits) await settled();
      for (const direction of turns) {
        editor.rotate(0, direction);
        if (waits) await settled();
      }
      editor.click(0, 0, 0);
      await settled();
      return editor.dump().roadPlacements;
    };
    const waited = await lay(true);

    expect(waited).toHaveLength(2);
    expect(await lay(false)).toEqual(waited);
  },
  TIMEOUT_MS,
);

it.each([
  { held: "curve", item: "track-piece:ldraw:53400" },
  { held: "crossover", item: "track-blueprint:crossover:ldraw:74746@8" },
])(
  "turns a $held held at a track's end when R and the click come before the engine answers",
  async ({ item }) => {
    const lay = async (waits: boolean) => {
      const started = await editorAnsweredByMessage();
      const { editor, backend } = started;
      await layStraights(started);
      editor.chooseItem(null);
      await chosen(editor, item);
      backend.aim(-2000, 1500);
      editor.pointerMove(0, 0);
      await answered(editor);
      backend.aim(500, 0);
      editor.pointerMove(0, 0);
      if (waits) await answered(editor);
      editor.rotate(0);
      if (waits) await answered(editor);
      editor.click(0, 0, 0);
      await answered(editor);
      return editor.dump().laidTrack;
    };
    const waited = await lay(true);

    expect(waited.length).toBeGreaterThan(4);
    expect(await lay(false)).toEqual(waited);
  },
  TIMEOUT_MS,
);

it.each<{
  readonly act: string;
  readonly acted: (started: Started, settled: () => Promise<void>) => Promise<void>;
}>([
  {
    act: "a copy pasted with a turn",
    acted: async ({ editor, backend }, settled) => {
      editor.click(0, 0, 0);
      await settled();
      editor.copySelection();
      editor.pasteClipboard();
      backend.aim(600, 300);
      editor.pointerMove(0, 0);
      editor.rotate(0);
      editor.click(0, 0, 0);
    },
  },
  {
    act: "a brick dragged and turned",
    acted: async ({ editor, backend }, settled) => {
      editor.click(0, 0, 0);
      await settled();
      editor.selectDragStart(0, 0, false);
      backend.aim(600, 300);
      editor.pointerMove(0, 0);
      editor.selectDragMove(0, 0);
      editor.rotate(0);
      editor.selectDragEnd(0, 0, 0);
    },
  },
  {
    act: "a track stroke",
    acted: async ({ editor, backend }, settled) => {
      await chosen(editor, STRAIGHTS);
      backend.aim(-960, 800);
      editor.pointerMove(0, 0);
      await settled();
      editor.dragStart(0, 0);
      backend.aim(320, 800);
      editor.pointerMove(0, 0);
      editor.dragMove(0, 0);
      editor.dragEnd(0, 0, 0);
    },
  },
])(
  "puts $act where the mouse let go of it when the view moves before the engine answers",
  async ({ acted }) => {
    const put = async (moves: boolean) => {
      const frames: FrameRequestCallback[] = [];
      const started = await editorAnsweredByMessage(frames);
      const { editor, backend } = started;
      const settled = () => answeredBetweenFrames(editor, frames);
      const brick = await importUsersBricks(editor, "my-brick.ldr", [
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      ]);
      await placeAt(editor, backend, brick, 0, 0);
      await settled();
      editor.chooseItem(null);
      backend.aim(10, 5);
      editor.pointerMove(0, 0);
      await settled();
      await acted(started, settled);
      if (moves) backend.aim(1000, 300);
      await settled();
      const { laidTrack } = editor.dump();
      const box = editor.placementsBox(editor.selectedPlacements());
      return { laidTrack, box, undo: editor.snapshot().history.undoDepth };
    };
    const still = await put(false);

    expect(still.undo).toBe(2);
    expect(await put(true)).toEqual(still);
  },
  TIMEOUT_MS,
);

async function afterTrain(
  atOnce: boolean,
  act: (started: Started, settled: () => Promise<void>) => Promise<void>,
) {
  const started = atOnce ? await startAimedEditor() : await editorAnsweredByMessage();
  const { editor, backend } = started;
  if (atOnce) disposals.push(() => editor.dispose());
  const settled = () => answered(editor);
  await layStraights(started);
  await placeAt(editor, backend, LOCOMOTIVE, -300, 0);
  await settled();
  await layStraights(started, 1200);
  await chosen(editor, null);
  await act(started, settled);
  await settled();
  const { selection, trains, history, selectionOpensJoins } = editor.snapshot();
  return {
    selected: selection?.members.map(({ kind }) => kind) ?? [],
    box: selection?.box,
    onRails: trains.map(({ onRails }) => onRails),
    rows: [...new Set(editor.dump().laidTrack.map(({ position }) => Number(position[4])))],
    undo: history.undoDepth,
    opensJoins: selectionOpensJoins,
  };
}

const TRACK = "track";

it.each([
  {
    acted: "two moves of everything",
    act: async ({ editor }: Started, settled: () => Promise<void>) => {
      editor.selectAll();
      editor.moveSelectionBy(0, 600, 0);
      await settled();
      editor.moveSelectionBy(0, 600, 0);
    },
    ends: {
      selected: ["train", ...Array<string>(8).fill(TRACK)],
      onRails: [true],
      rows: [60, 120],
    },
  },
  {
    acted: "a move away from a piece that stays",
    act: async ({ editor, backend }: Started) => {
      editor.selectAll();
      backend.aim(-800, 1200);
      editor.toggleSelected(0, 0);
      editor.moveSelectionBy(0, 600, 0);
    },
    ends: { onRails: [true], rows: [30, 60, 90], opensJoins: 1 },
  },
  {
    acted: "two undos in a row",
    act: async ({ editor }: Started, settled: () => Promise<void>) => {
      editor.selectAll();
      editor.moveSelectionBy(0, 600, 0);
      await settled();
      editor.undo(0);
      editor.undo(0);
    },
    ends: { selected: ["train", ...Array<string>(4).fill(TRACK)], onRails: [true], rows: [0] },
  },
  {
    acted: "an undo and Delete with only the train selected",
    act: async ({ editor, backend }: Started) => {
      backend.aim(-300, 0);
      editor.click(0, 0, 0);
      editor.undo(0);
      editor.deleteSelection(0);
    },
    ends: { selected: [], onRails: [], rows: [0] },
  },
  {
    acted: "an undo and a Ctrl-drag",
    act: async ({ editor, backend }: Started, settled: () => Promise<void>) => {
      editor.selectAll();
      editor.moveSelectionBy(0, 600, 0);
      await settled();
      editor.undo(0);
      backend.aim(-800, 0);
      editor.selectDragStart(0, 0, true);
      backend.aim(-800, 400);
      editor.selectDragMove(0, 0);
      editor.selectDragEnd(0, 0, 0);
    },
    ends: { onRails: [true], rows: [20, 80] },
  },
])(
  "keeps a selected train with the track it stands on through $acted, whether the engine answers at once or later",
  async ({ act, ends }) => {
    const atOnce = await afterTrain(true, act);

    expect(atOnce).toMatchObject(ends);
    expect(await afterTrain(false, act)).toEqual(atOnce);
  },
  TIMEOUT_MS,
);

async function customTrainsAfterSetup() {
  const started = await editorAnsweredByMessage();
  const { editor, backend, container } = started;
  container.rebind(SIM_WORKER_FACTORY).toConstantValue(() => new MessageChannel().port1);
  const bytes = new Uint8Array(
    await readFile(new URL("../../../import/test-data/my-flatbed-wagon.ldr", import.meta.url)),
  );
  expect(await editor.importModelFile({ name: "my-flatbed-wagon.ldr", bytes })).toBe(true);
  await answered(editor);
  const wagon = editor.snapshot().modelImport?.item;
  if (!wagon) throw new Error("custom wagon was not imported");
  await layStraights(started);
  await layStraights(started, SECOND_LINE_LDU);
  await placeAt(editor, backend, wagon, -300, 0);
  await answered(editor);
  await placeAt(editor, backend, wagon, -300, SECOND_LINE_LDU);
  await answered(editor);
  await layStraights(started, 4000);
  await chosen(editor, null);
  await answered(editor);
  backend.aim(-300, 0);
  editor.click(0, 0, 0);
  await answered(editor);
  const input = container.get(INPUT_CONTROLLER);
  const outcomes = container.get(OUTCOMES);
  const press = (key: string, ctrlKey = false, shiftKey = false) => {
    input.keyDown({
      key,
      ctrlKey,
      metaKey: false,
      shiftKey,
      altKey: false,
      repeat: false,
      composing: false,
      timeStampMs: 0,
      focus: LAYOUT_FOCUS,
    });
    input.keyUp({
      key,
      ctrlKey,
      metaKey: false,
      shiftKey,
      altKey: false,
      repeat: false,
      composing: false,
      timeStampMs: 0,
      focus: LAYOUT_FOCUS,
    });
  };
  return { ...started, press, outcomes };
}

it(
  "deletes only the selected train when Delete follows an undo before the worker answers",
  async () => {
    const started = await customTrainsAfterSetup();
    const { editor, press, outcomes } = started;
    const selected = editor.snapshot().selection;
    expect(selected?.members.map((member) => member.kind)).toEqual(["train"]);
    const before = editor.dump();
    press("z", true);
    expect(editor.snapshot().selection).toBeNull();
    expect(editor.layoutWaiting()).toBe(true);
    press("Delete");
    expect(editor.snapshot().trains).toHaveLength(2);
    await answered(editor);
    const after = editor.dump();
    expect(editor.snapshot().trains).toHaveLength(1);
    expect(after.placements.refId).toEqual(before.placements.refId);
    expect([...new Set(after.laidTrack.map(({ position }) => Number(position[4])))]).toEqual([
      0,
      SECOND_LINE_LDU / STUD_LDU,
    ]);
    expect(editor.snapshot().selection).toBeNull();

    editor.selectAll();
    await answered(editor);
    const remaining = editor
      .snapshot()
      .selection?.members.filter((member) => member.kind === "train");
    expect(remaining).toHaveLength(1);
    expect(remaining?.[0]?.box.minZ).toBeGreaterThan(SECOND_LINE_LDU / 2);
    await layStraights(started, 4000);
    await chosen(editor, null);
    editor.selectPlacements([]);
    await answered(editor);

    press("z", true);
    expect(editor.snapshot().selection).toBeNull();
    press("Delete");
    await answered(editor);
    expect(editor.snapshot().trains).toHaveLength(1);
    const latest = outcomes.latest();
    expect(latest && spokenText(latest.text)).toContain("nothing is selected");
  },
  TIMEOUT_MS,
);

it.each([
  { key: "r", ctrl: false, shift: false },
  { key: "r", ctrl: false, shift: true },
  { key: "d", ctrl: true, shift: false },
  { key: "f", ctrl: false, shift: false },
  { key: "c", ctrl: true, shift: false },
  { key: "ArrowRight", ctrl: false, shift: false },
  { key: "g", ctrl: true, shift: false },
  { key: "g", ctrl: true, shift: true },
])(
  "applies $key (Ctrl $ctrl, Shift $shift) to a selected train whose view waits for the worker",
  async ({ key, ctrl, shift }) => {
    const run = async (wait: boolean) => {
      const started = await customTrainsAfterSetup();
      const { editor, container, press, outcomes } = started;
      const camera = container.get(EDITOR_CAMERA);
      const focused = vi.spyOn(camera, "focus");
      press("z", true);
      const pending = editor.layoutWaiting() && editor.snapshot().selection === null;
      if (wait) await answered(editor);
      press(key, ctrl, shift);
      await answered(editor);
      const snapshot = editor.snapshot();
      const latest = outcomes.latest();
      return {
        pending,
        placements: started.editor.dump().placements.refId.length,
        consists: editor.snapshot().trains.map(({ onRails }) => onRails),
        selected: snapshot.selection?.members.map((member) => ({
          kind: member.kind,
          box: member.box,
        })),
        mode: snapshot.mode,
        active: snapshot.activeItem,
        clipboard: snapshot.clipboard,
        camera: focused.mock.calls.map(([box]) => box),
        outcome: latest ? spokenText(latest.text) : null,
        refusal: snapshot.selectionRefusal,
      };
    };
    const pending = await run(false);
    expect(pending.pending).toBe(true);
    expect(pending.outcome ?? "").not.toContain("nothing is selected");
    expect({
      focused: key === "f" ? pending.camera.length : 0,
      placing: key === "d" ? pending.mode === "place" : false,
    }).toEqual({ focused: key === "f" ? 1 : 0, placing: key === "d" });
    expect(await run(true)).toEqual(pending);
  },
  TIMEOUT_MS,
);

it(
  "deletes the train that was selected when Delete was pressed, even if the selection changes while waiting",
  async () => {
    const { editor, backend, press } = await customTrainsAfterSetup();
    press("z", true);
    expect(editor.snapshot().selection).toBeNull();
    expect(editor.layoutWaiting()).toBe(true);
    press("Delete");
    backend.aim(-300, SECOND_LINE_LDU);
    editor.click(0, 0, 0);
    await answered(editor);
    expect(editor.snapshot().trains).toHaveLength(1);
    editor.selectAll();
    await answered(editor);
    const remaining = editor
      .snapshot()
      .selection?.members.filter((member) => member.kind === "train");
    expect(remaining).toHaveLength(1);
    expect(remaining?.[0]?.box.minZ).toBeGreaterThan(SECOND_LINE_LDU / 2);
  },
  TIMEOUT_MS,
);
