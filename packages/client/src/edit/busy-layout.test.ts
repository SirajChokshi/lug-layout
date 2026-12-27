import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { Editor, IEditor } from "./editor.ts";
import type { TurnDirection } from "./turn.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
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

async function rampEditor() {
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
  return { editor, settled, line };
}

it(
  "still counts a ramp as held up once undo takes away a line laid elsewhere",
  async () => {
    const { editor, settled, line } = await rampEditor();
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

    const internal = editor as Editor;
    const seats = () =>
      internal["trackBridges"].current().map((piece, _, all) => ({
        key: piece.key,
        joints: piece.joints.map((joint) => all[joint]?.key).toSorted(),
        carriers: piece.carriers.length,
      }));
    const currentSeats = () => {
      const all = internal["trackWorld"].drawing()?.seatPieces() ?? [];
      return all.map((piece) => ({
        key: piece.key,
        joints: piece.joints.map((joint) => all[joint]?.key).toSorted(),
        carriers: piece.carriers.length,
      }));
    };
    expect(seats()).toEqual(currentSeats());
    editor.undo(0);
    editor.undo(0);
    await settled();
    expect(seats()).toEqual(currentSeats());
    expect(seats()).toHaveLength(4);
    editor.redo(0);
    await settled();
    expect(seats()).toEqual(currentSeats());
    expect(editor.snapshot().track?.unsupported).toBe(0);
  },
  TIMEOUT_MS,
);

it.each([
  { when: "clearance is still waiting", blocked: true },
  { when: "clearance can finish", blocked: false },
])(
  "finishes a waiting full layout check when track joints arrive and $when",
  async ({ blocked }) => {
    const { editor, settled, line } = await rampEditor();
    await line([-960, 0], [320, 0]);
    await line([320, 0], [1600, 0], 1);
    await settled();

    const internal = editor as Editor;
    const evaluation = (
      internal["plans"] as unknown as {
        evaluation: { raisedSources: Map<number, ReadonlyMap<number, number>> };
      }
    ).evaluation;
    const raised = () =>
      [...evaluation.raisedSources.values()].reduce((sum, rows) => sum + rows.size, 0);
    const expected = raised();
    expect(expected).toBeGreaterThan(0);

    internal["plans"].setRaisedTrack(new Map(), new Map());
    expect(raised()).toBe(0);
    let waiting = true;
    const original = internal["reportClearance"].bind(internal);
    internal["reportClearance"] = () => {
      if (waiting) throw LAYOUT_PENDING;
      original();
    };
    try {
      internal["layoutChanged"]();
      expect(internal["deferredWork"].has("layout checks")).toBe(true);
      waiting = blocked;
      internal["trackGraphSettled"]();
      expect(internal["deferredWork"].has("layout checks")).toBe(blocked);
      waiting = false;
      internal["runDeferredWork"]();
      await settled();
      expect(raised()).toBe(expected);
      expect(editor.snapshot().track?.unsupported).toBe(0);
    } finally {
      waiting = false;
      internal["reportClearance"] = original;
    }
  },
  TIMEOUT_MS,
);

it(
  "updates track seats and ramp warnings when track joints arrive, also after waiting",
  async () => {
    const { editor, settled, line } = await rampEditor();
    await line([-960, 0], [320, 0]);
    await line([320, 0], [1600, 0], 1);
    await settled();
    const internal = editor as Editor;
    const clearance = vi.spyOn(internal["trackWorld"], "measureClearance");
    const seats = () => [...internal["bridgedPieces"].keys()].toSorted();
    const expected = seats();
    expect(expected.length).toBeGreaterThan(0);

    for (const delayed of [false, true]) {
      internal["bridgedPieces"].clear();
      internal["syncedSeatPieces"] = null;
      internal["trackBridges"].layWith([]);
      const world = internal["trackWorld"];
      const support = delayed
        ? vi.spyOn(world, "measureSupport").mockImplementationOnce(() => {
            throw LAYOUT_PENDING;
          })
        : null;
      try {
        internal["trackGraphSettled"]();
        expect(internal["deferredWork"].has("layout checks")).toBe(delayed);
      } finally {
        support?.mockRestore();
      }
      internal["runDeferredWork"]();
      await settled();
      expect(seats()).toEqual(expected);
      expect(internal["syncedSeatPieces"]).toBe(internal["trackWorld"].drawing()?.seatPieces());
      expect(editor.snapshot().track?.unsupported).toBe(0);
      expect(clearance).not.toHaveBeenCalled();
    }
    clearance.mockRestore();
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
