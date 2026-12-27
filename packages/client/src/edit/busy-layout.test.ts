import type { ISceneBackend } from "@brr/render";
import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_FOCUS } from "../input/key-focus.ts";
import { LayoutTrackEngine } from "../layout/layout-link.ts";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import {
  INPUT_CONTROLLER,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  PLAN_SERVICE,
  SIM_WORKER_FACTORY,
} from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { TrackDrawing } from "./track-drawing.ts";
import type { TurnDirection } from "./turn.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const CABOOSE = "omr:10014-1";
const CROSSING = "ldraw:32087";
const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function editorAnsweredByMessage(frames: FrameRequestCallback[] = []) {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const started = await startAimedEditor((bound: Container) => {
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    bound.rebind(SIM_WORKER_FACTORY).toConstantValue(() => new MessageChannel().port1);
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

async function layStraights({ editor, backend }: Started): Promise<void> {
  await chosen(editor, STRAIGHTS);
  backend.aim(-960, 0);
  editor.pointerMove(0, 0);
  await answered(editor);
  editor.dragStart(0, 0);
  backend.aim(320, 0);
  editor.dragMove(0, 0);
  await answered(editor);
  editor.dragEnd(0, 0, 0);
  await answered(editor);
}

async function editorCountingOpenEnds() {
  const started = await editorAnsweredByMessage();
  const plans = started.container.get(PLAN_SERVICE);
  const listed: number[] = [];
  const look = () => {
    const open = plans.sandboxIssues().filter(({ rule }) => rule === "trackOpenEnd").length;
    if (listed.at(-1) !== open) listed.push(open);
  };
  disposals.push(plans.subscribe(look));
  const listedDuring = async (act: () => unknown) => {
    listed.length = 0;
    look();
    await act();
    await answered(started.editor);
    return [...listed];
  };
  return { started, listedDuring };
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
  "lists only the track ends that stay open while the engine works out which ends join",
  async () => {
    const { started, listedDuring } = await editorCountingOpenEnds();
    const { editor } = started;
    const laid = await listedDuring(() => layStraights(started));
    const undone = await listedDuring(() => editor.undo(0));
    const redone = await listedDuring(() => editor.redo(0));
    const { bytes } = await editor.exportWorld();
    const other = await editorCountingOpenEnds();
    const opened = await other.listedDuring(() => other.started.editor.importWorld(bytes));

    expect({ laid, undone, redone, opened }).toEqual({
      laid: [0, 2],
      undone: [2, 0],
      redone: [0, 2],
      opened: [0, 2],
    });
  },
  TIMEOUT_MS,
);

it.each<{
  readonly act: string;
  readonly mode: string;
  readonly selected: number;
  readonly taken: (editor: IEditor, laid: ReturnType<IEditor["selectedPlacements"]>) => void;
}>([
  {
    act: "a laid piece is picked from a list",
    mode: "select",
    selected: 1,
    taken: (editor, laid) => editor.selectPlacements(laid.slice(0, 1)),
  },
  {
    act: "the tape measure is picked",
    mode: "measure",
    selected: 0,
    taken: (editor) => editor.setMeasuring(true),
  },
  {
    act: "the table tool is picked",
    mode: "table",
    selected: 0,
    taken: (editor) => editor.setTableTool(true),
  },
  {
    act: "a note tool is picked",
    mode: "zone",
    selected: 0,
    taken: (editor) => editor.setNoteTool("zone"),
  },
  {
    act: "the plan is opened",
    mode: "select",
    selected: 0,
    taken: (editor) => editor.putDownTrack(),
  },
])(
  "puts the track down when $act while the engine is asked about table seams again",
  async ({ mode, selected, taken }) => {
    const frames: FrameRequestCallback[] = [];
    const { editor, backend, container } = await editorAnsweredByMessage(frames);
    const settled = () => answeredBetweenFrames(editor, frames);
    const seams = vi.spyOn(LayoutTrackEngine.prototype, "trackSeamsSet");
    const plans = container.get(PLAN_SERVICE);
    plans.drawTable({ minX: -1280, minZ: -1280, maxX: 320, maxZ: 1280 });
    await settled();
    plans.drawTable({ minX: 320, minZ: -1280, maxX: 2880, maxZ: 1280 });
    await settled();
    await chosen(editor, STRAIGHTS);
    backend.aim(-960, 0);
    editor.pointerMove(0, 0);
    await settled();
    editor.dragStart(0, 0);
    backend.aim(-320, 0);
    editor.dragMove(0, 0);
    await settled();
    editor.dragEnd(0, 0, 0);
    await settled();
    editor.chooseItem(null);
    editor.selectAll();
    const laid = editor.selectedPlacements();
    await chosen(editor, STRAIGHTS);
    editor.pointerMove(0, 0);
    await settled();
    const offered = editor.snapshot().track?.extend !== null;
    const engine = seams.mock.contexts.at(-1);
    const [known] = seams.mock.calls.at(-1) ?? [];
    if (engine instanceof LayoutTrackEngine && known) engine.trackSeamsSet(known);
    taken(editor, laid);
    await settled();

    expect({
      offered,
      mode: editor.snapshot().mode,
      selected: editor.selectedPlacements().length,
    }).toEqual({ offered: true, mode, selected });
  },
  TIMEOUT_MS,
);

it("offers the next piece at the end of a line drawn on a table with a finger", async () => {
  const frames: FrameRequestCallback[] = [];
  const { editor, backend, container } = await editorAnsweredByMessage(frames);
  const settled = () => answeredBetweenFrames(editor, frames);
  container.get(PLAN_SERVICE).drawTable({ minX: -960, minZ: -320, maxX: 960, maxZ: 320 });
  await settled();
  await chosen(editor, STRAIGHTS);
  backend.aim(-800, 0);
  editor.pointerMove(0, 0);
  await settled();
  editor.dragStart(0, 0);
  backend.aim(160, 0);
  editor.dragMove(0, 0);
  await settled();
  editor.dragEnd(0, 0, 0);
  editor.pointerLeave();
  await settled();
  const { track } = editor.snapshot();
  const offered = { pieces: track?.pieces, goesOn: track?.extend?.continuing };
  editor.extendTrack("left", 0);
  await settled();

  expect({ offered, added: editor.snapshot().track?.pieces }).toEqual({
    offered: { pieces: 3, goesOn: true },
    added: 4,
  });
}, 120_000);

it(
  "still counts a ramp as held up once undo takes away a line laid elsewhere",
  async () => {
    const frames: FrameRequestCallback[] = [];
    const { editor, backend } = await editorAnsweredByMessage(frames);
    const settled = () => answeredBetweenFrames(editor, frames);
    const line = async (
      from: readonly [number, number],
      to: readonly [number, number],
      plates = 0,
    ) => {
      await chosen(editor, STRAIGHTS);
      editor.raiseTrack(plates);
      backend.aim(...from);
      editor.pointerMove(0, 0);
      await settled();
      editor.dragStart(0, 0);
      backend.aim(...to);
      editor.dragMove(0, 0);
      await settled();
      editor.dragEnd(0, 0, 0);
      await settled();
      editor.dropTrackEnd();
      editor.raiseTrack(-plates);
      editor.chooseItem(null);
    };
    const state = () => ({
      pieces: editor.dump().laidTrack.length,
      ramps: editor.dump().laidTrack.filter(({ rise }) => rise === 1).length,
      unsupported: editor.snapshot().track?.unsupported,
    });
    await line([-960, 0], [320, 0]);
    await line([320, 0], [1600, 0], 1);
    const ramp = state();
    await line([-960, 960], [320, 960]);
    const elsewhere = state();
    editor.undo(0);
    await settled();
    const undone = state();
    editor.redo(0);
    await settled();

    expect({ ramp, elsewhere, undone, redone: state() }).toEqual({
      ramp: { pieces: 8, ramps: 1, unsupported: 0 },
      elsewhere: { pieces: 12, ramps: 1, unsupported: 0 },
      undone: { pieces: 8, ramps: 1, unsupported: 0 },
      redone: { pieces: 12, ramps: 1, unsupported: 0 },
    });
  },
  TIMEOUT_MS,
);

it(
  "checks a held group once for each answer, not again on every frame",
  async () => {
    const frames: FrameRequestCallback[] = [];
    const started = await editorAnsweredByMessage(frames);
    const { editor, backend } = started;
    const settled = () => answeredBetweenFrames(editor, frames);
    const brick = await importUsersBricks(editor, "my-brick.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    await layStraights(started);
    for (const x of [-400, -200, 0]) {
      await placeAt(editor, backend, brick, x, 400);
      await settled();
    }
    editor.chooseItem(null);
    editor.selectAll();
    editor.copySelection();
    editor.pasteClipboard();
    await settled();
    const checks = vi.spyOn(TrackDrawing.prototype, "modelBlocker");
    backend.aim(600, 800);
    editor.pointerMove(0, 0);
    let answers = 0;
    let repeated = 0;
    while (editor.layoutWaiting() && answers < 200) {
      const before = checks.mock.calls.length;
      for (let k = 0; k < 10; k++) for (const frame of frames.splice(0)) frame(performance.now());
      repeated = Math.max(repeated, checks.mock.calls.length - before);
      answers++;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await settled();

    expect({
      waited: answers > 1,
      checked: checks.mock.calls.length > 0,
      repeated,
      held: editor.snapshot().gesture?.kind,
    }).toEqual({ waited: true, checked: true, repeated: 0, held: "paste" });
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

it(
  "selects a train again with its track once undo brings both back, so Delete takes both",
  async () => {
    const frames: FrameRequestCallback[] = [];
    const started = await editorAnsweredByMessage(frames);
    const { editor, backend } = started;
    const settled = () => answeredBetweenFrames(editor, frames);
    const state = () => {
      const { selection, track, trains, selectionRefusal } = editor.snapshot();
      return {
        trains: trains.length,
        pieces: track?.pieces ?? 0,
        selected: { trains: selection?.tally.trains ?? 0, pieces: selection?.tally.pieces ?? 0 },
        refused: selectionRefusal,
      };
    };
    await layStraights(started);
    editor.chooseItem(null);
    await placeAt(editor, backend, CABOOSE, -320, 0);
    await settled();
    editor.chooseItem(null);
    editor.selectAll();
    await settled();
    const chosenBoth = state();
    editor.deleteSelection(0);
    await settled();
    const deleted = state();
    editor.undo(0);
    await settled();
    const undone = state();
    editor.deleteSelection(0);
    await settled();

    const both = { trains: 1, pieces: 4, selected: { trains: 1, pieces: 4 }, refused: null };
    const neither = { trains: 0, pieces: 0, selected: { trains: 0, pieces: 0 }, refused: null };
    expect({ chosenBoth, deleted, undone, again: state() }).toEqual({
      chosenBoth: both,
      deleted: neither,
      undone: both,
      again: neither,
    });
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

const WAGON = "omr:10014-1";

it("keeps a train on its rails and joined ends closed while the engine works out a change to other track", async () => {
  const frames: FrameRequestCallback[] = [];
  const started = await editorAnsweredByMessage(frames);
  const { editor, backend } = started;
  const settled = () => answeredBetweenFrames(editor, frames);
  const drawn = new Set<number>();
  const scene: ISceneBackend = backend;
  vi.spyOn(scene, "setVehicle").mockImplementation((vehicle) => void drawn.add(vehicle));
  vi.spyOn(scene, "deleteVehicle").mockImplementation((vehicle) => void drawn.delete(vehicle));
  const shown = () => {
    const { trains, track } = editor.snapshot();
    return `${drawn.size} drawn, ${trains.filter(({ onRails }) => onRails).length} on rails, ${track?.openEnds} open ends`;
  };
  const during = async (edit: () => void) => {
    const seen = new Set<string>();
    edit();
    for (let turn = 0; turn < 40; turn++) {
      seen.add(shown());
      for (const frame of frames.splice(0)) frame(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await settled();
    seen.add(shown());
    return [...seen];
  };
  await layStraights(started);
  editor.chooseItem(null);
  await placeAt(editor, backend, WAGON, -320, 0);
  await settled();
  editor.chooseItem(null);
  backend.aim(160, 0);
  editor.click(0, 0, 0);
  await settled();
  const before = shown();
  const deleted = await during(() => editor.deleteSelection(0));
  const undone = await during(() => editor.undo(0));
  const redone = await during(() => editor.redo(0));
  const yard = await importUsersBricks(editor, "my-yard.ldr", [
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 72 320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  ]);
  const place = async (item: string, x: number, z: number) => {
    await chosen(editor, item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settled();
    const seen = await during(() => editor.click(0, 0, 0));
    editor.chooseItem(null);
    return seen;
  };
  const firstYard = await place(yard, 0, 960);
  const onYard = await place(WAGON, 0, 960);
  const secondYard = await place(yard, 0, 1920);

  const one = "1 drawn, 1 on rails";
  const two = "2 drawn, 2 on rails";
  expect({ before, deleted, undone, redone, firstYard, onYard, secondYard }).toEqual({
    before: `${one}, 2 open ends`,
    deleted: [`${one}, 2 open ends`],
    undone: [`${one}, 4 open ends`, `${one}, 2 open ends`],
    redone: [`${one}, 2 open ends`],
    firstYard: [`${one}, 6 open ends`, `${one}, 4 open ends`],
    onYard: [`${two}, 4 open ends`],
    secondYard: [`${two}, 8 open ends`, `${two}, 6 open ends`],
  });
}, 120_000);

async function pastedLine(waits: boolean) {
  const frames: FrameRequestCallback[] = [];
  const started = await editorAnsweredByMessage(frames);
  const { editor, backend } = started;
  const settled = () => answeredBetweenFrames(editor, frames);
  await layStraights(started);
  editor.chooseItem(null);
  await placeAt(editor, backend, WAGON, -320, 0);
  await settled();
  editor.chooseItem(null);
  editor.undo(0);
  editor.undo(0);
  await settled();
  editor.redo(0);
  editor.redo(0);
  if (waits) await settled();
  editor.selectAll();
  editor.copySelection();
  await settled();
  backend.aim(-320, 960);
  editor.pasteClipboard();
  editor.pointerMove(0, 0);
  await settled();
  editor.click(0, 0, 0);
  await settled();
  const { trains, track } = editor.snapshot();
  return { trains: trains.map(({ onRails }) => onRails), pieces: track?.pieces };
}

it("copies a train with the track it stands on when the copy comes right after redo lays the track again", async () => {
  expect({ waited: await pastedLine(true), atOnce: await pastedLine(false) }).toEqual({
    waited: { trains: [true, true], pieces: 8 },
    atOnce: { trains: [true, true], pieces: 8 },
  });
}, 120_000);

const deletesEverything = (editor: IEditor): void => {
  editor.selectAll();
  editor.deleteSelection(0);
};
const undoesTwice = (editor: IEditor): void => {
  editor.undo(0);
  editor.undo(0);
};
const redoesTwice = (editor: IEditor): void => {
  editor.redo(0);
  editor.redo(0);
};

it.each([
  { step: "undo", lifts: deletesEverything, laysAgain: (editor: IEditor) => editor.undo(0) },
  { step: "redo", lifts: undoesTwice, laysAgain: redoesTwice },
])(
  "deletes a train with the track it stands on when Select everything and Delete are pressed right after $step lays the track again",
  async ({ lifts, laysAgain }) => {
    const cleared = async (waits: boolean) => {
      const frames: FrameRequestCallback[] = [];
      const started = await editorAnsweredByMessage(frames);
      const { editor, backend, container } = started;
      const input = container.get(INPUT_CONTROLLER);
      const press = (key: string, ctrlKey = false) =>
        input.keyDown({
          key,
          ctrlKey,
          metaKey: false,
          shiftKey: false,
          altKey: false,
          repeat: false,
          composing: false,
          timeStampMs: 0,
          focus: LAYOUT_FOCUS,
        });
      const settled = () => answeredBetweenFrames(editor, frames);
      await layStraights(started);
      editor.chooseItem(null);
      await placeAt(editor, backend, WAGON, -320, 0);
      await settled();
      editor.chooseItem(null);
      lifts(editor);
      await settled();
      laysAgain(editor);
      if (waits) await settled();
      press("a", true);
      press("Delete");
      await settled();
      const { trains, track, selectionRefusal } = editor.snapshot();
      return { trains: trains.length, pieces: track?.pieces, selectionRefusal };
    };
    const nothingLeft = { trains: 0, pieces: 0, selectionRefusal: null };

    expect({ waited: await cleared(true), atOnce: await cleared(false) }).toEqual({
      waited: nothingLeft,
      atOnce: nothingLeft,
    });
  },
  TIMEOUT_MS,
);

it.each([
  { then: "deletes", deletes: true },
  { then: "shows", deletes: false },
])(
  "keeps the piece picked from a list after Select everything, both pressed right after undo lays the track again, and $then only that piece",
  async ({ deletes }) => {
    const frames: FrameRequestCallback[] = [];
    const started = await editorAnsweredByMessage(frames);
    const { editor, backend } = started;
    const settled = () => answeredBetweenFrames(editor, frames);
    await layStraights(started);
    editor.chooseItem(null);
    await placeAt(editor, backend, WAGON, -320, 0);
    await settled();
    editor.chooseItem(null);
    deletesEverything(editor);
    await settled();
    editor.undo(0);
    editor.selectAll();
    const piece = editor.selectedPlacements().slice(0, 1);
    const before = editor.snapshot().track?.pieces ?? 0;
    editor.selectPlacements(piece);
    if (deletes) editor.deleteSelection(0);
    await settled();
    const { trains, track, selection } = editor.snapshot();

    expect({
      picked: piece.length,
      trains: trains.length,
      pieces: track?.pieces,
      selected: selection?.members.length ?? 0,
    }).toEqual({
      picked: 1,
      trains: 1,
      pieces: deletes ? before - 1 : before,
      selected: deletes ? 0 : 1,
    });
  },
  120_000,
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

it(
  "lays a line across another one on two tables that stand side by side",
  async () => {
    const frames: FrameRequestCallback[] = [];
    const { editor, backend, container } = await editorAnsweredByMessage(frames);
    const settled = () => answeredBetweenFrames(editor, frames);
    const plans = container.get(PLAN_SERVICE);
    plans.drawTable({ minX: -1280, minZ: -1280, maxX: 320, maxZ: 1280 });
    await settled();
    plans.drawTable({ minX: 320, minZ: -1280, maxX: 2880, maxZ: 1280 });
    await settled();
    const line = async (from: readonly [number, number], to: readonly [number, number]) => {
      await chosen(editor, STRAIGHTS);
      backend.aim(...from);
      editor.pointerMove(0, 0);
      await settled();
      editor.dragStart(0, 0);
      backend.aim(...to);
      editor.dragMove(0, 0);
      await settled();
      editor.dragEnd(0, 0, 0);
      await settled();
      editor.dropTrackEnd();
      return editor.dump().laidTrack.map(({ ref }) => ref);
    };
    const first = await line([-960, 0], [960, 0]);
    const both = await line([160, -960], [160, 960]);

    expect({
      first: first.length,
      both: both.length,
      crossings: both.filter((ref) => ref === CROSSING).length,
    }).toEqual({ first: 6, both: 12, crossings: 1 });
  },
  TIMEOUT_MS,
);

it(
  "shows how a loop would close when the engine is still checking the closing track",
  async () => {
    const frames: FrameRequestCallback[] = [];
    const { editor, backend } = await editorAnsweredByMessage(frames);
    const settled = () => answeredBetweenFrames(editor, frames);
    await chosen(editor, STRAIGHTS);
    const lines = [
      { from: -960, to: -320, z: 0 },
      { from: 960, to: 640, z: 320 },
    ];
    for (const { from, to, z } of lines) {
      backend.aim(from, z);
      editor.pointerMove(0, 0);
      await settled();
      editor.dragStart(0, 0);
      backend.aim(to, z);
      editor.dragMove(0, 0);
      await settled();
      editor.dragEnd(0, 0, 0);
      await settled();
    }
    const [closure] = editor.snapshot().track?.loops.closures ?? [];
    if (!closure) throw new Error("no loop to close");
    editor.previewTrackLoop(closure.key);
    const waited = editor.layoutWaiting();
    await settled();
    const shown = editor.snapshot().track?.loops.previewed;
    editor.previewTrackLoop(null);
    await settled();

    expect({ waited, shown, left: editor.snapshot().track?.loops.previewed }).toEqual({
      waited: true,
      shown: closure.key,
      left: null,
    });
  },
  TIMEOUT_MS,
);

it(
  "says a line joined again when redo brings it back",
  async () => {
    const started = await editorAnsweredByMessage();
    const { editor, backend } = started;
    await layStraights(started);
    const line = async (from: number, to: number) => {
      backend.aim(from, 0);
      editor.pointerMove(0, 0);
      await answered(editor);
      editor.dragStart(0, 0);
      backend.aim(to, 0);
      editor.dragMove(0, 0);
      await answered(editor);
      editor.dragEnd(0, 0, 0);
      await answered(editor);
    };
    await line(1600, 960);
    const said = () => editor.snapshot().track?.lastCommit;
    const apart = said();
    await line(320, 960);
    const joined = said();
    editor.undo(0);
    await answered(editor);
    const undone = said();
    editor.redo(0);
    await answered(editor);

    expect({ apart, joined, undone, redone: said() }).toEqual({
      apart: "laid",
      joined: "joined",
      undone: null,
      redone: "joined",
    });
  },
  TIMEOUT_MS,
);
