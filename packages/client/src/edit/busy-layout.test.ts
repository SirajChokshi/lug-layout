import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER, PLAN_SERVICE } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { TurnDirection } from "./turn.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const MOST_LOOP_ANSWERS = 20;
const CROSSING = "ldraw:32087";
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
  "offers to close a gap beside a road within a few engine answers",
  async () => {
    const frames: FrameRequestCallback[] = [];
    const { editor, backend } = await editorAnsweredByMessage(frames);
    const settled = () => answeredBetweenFrames(editor, frames);
    const road = await importUsersBricks(editor, "my-road.ldr", [
      "1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat",
    ]);
    await placeAt(editor, backend, road, 160, 0);
    await settled();
    await chosen(editor, STRAIGHTS);
    const lines = [
      { from: -960, to: -320, z: 0 },
      { from: 960, to: 640, z: 320 },
    ];
    for (const { from, to, z } of lines) {
      await settled();
      backend.aim(from, z);
      editor.pointerMove(0, 0);
      await settled();
      editor.dragStart(0, 0);
      backend.aim(to, z);
      editor.dragMove(0, 0);
      await settled();
      editor.dragEnd(0, 0, 0);
    }
    const offered = () => {
      const loops = editor.snapshot().track?.loops;
      return loops && loops.checked === loops.pairs ? loops.closures.length : null;
    };
    let answers = 0;
    while (offered() === null && answers < 1000) {
      for (const frame of frames.splice(0)) frame(performance.now());
      for (let k = 0; k < 1000 && editor.layoutWaiting(); k++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      answers++;
    }

    expect({ offered: offered(), answers: answers <= MOST_LOOP_ANSWERS ? "few" : answers }).toEqual(
      {
        offered: 1,
        answers: "few",
      },
    );
  },
  TIMEOUT_MS,
);
