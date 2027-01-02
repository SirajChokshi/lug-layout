import { ASSET_FETCHER } from "@brr/catalog";
import { STUD_LDU } from "@brr/math";
import { LevelCrossings } from "@brr/domain";
import type { ISceneBackend } from "@brr/render";
import type { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_PENDING, isLayoutPending } from "../layout/layout-link.ts";
import { runEditorAction } from "../commands/editor-commands.ts";
import { LAYOUT_FOCUS } from "../input/key-focus.ts";
import { spokenText } from "../outcomes/outcome-text.ts";
import {
  EDITOR_CAMERA,
  INPUT_CONTROLLER,
  LAYOUT_DRIVE,
  LAYOUT_LINK,
  LAYOUT_WORKER,
  OUTCOMES,
  PLACEABLE_CATALOG,
  PLAN_SERVICE,
  SIM_WORKER_FACTORY,
  TRACK_WORLD,
} from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { Editor, IEditor } from "./editor.ts";
import type { TurnDirection } from "./turn.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const MOST_LOOP_ANSWERS = 10;
const CROSSING = "ldraw:32087";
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

it(
  "drops old track outlines between plan-sheet exports in a world without roads",
  async () => {
    const started = await editorAnsweredByMessage();
    const { editor, container } = started;
    await layStraights(started);
    editor.chooseItem(null);
    editor.setPlacementMode("precise");
    const track = container.get(TRACK_WORLD).drawing();
    if (!track) throw new Error("no track drawing");
    const count = track.pieceCount;
    expect(count).toBeGreaterThan(0);
    const sizes: number[] = [];
    for (let k = 0; k < 6; k++) {
      editor.selectAll();
      await answered(editor);
      editor.moveSelectionBy(0, 200, 0);
      await answered(editor);
      const shapes = editor["planSheetShapes"]();
      for (let i = 0; i < track.pieceCount; i++) shapes.trackOutlineOf(i);
      sizes.push(track["crossingOutlines"].size + track["previousCrossingOutlines"].size);
    }
    expect(sizes[0]).toBeGreaterThanOrEqual(count);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2 * count);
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
  readonly act: string;
  readonly mode: string;
  readonly selected: number;
  readonly clicked?: boolean;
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
    taken: (editor) => editor.inOrder(() => editor.setMeasuring(true), false, "tool"),
  },
  {
    act: "the table tool is picked",
    mode: "table",
    selected: 0,
    taken: (editor) => editor.inOrder(() => editor.setTableTool(true), false, "tool"),
  },
  {
    act: "a note tool is picked",
    mode: "zone",
    selected: 0,
    taken: (editor) => editor.inOrder(() => editor.setNoteTool("zone"), false, "tool"),
  },
  {
    act: "the plan is opened",
    mode: "select",
    selected: 0,
    taken: (editor) => editor.putDownTrack(),
  },
  {
    act: "Measure follows a panel choice",
    mode: "measure",
    selected: 0,
    clicked: true,
    taken: (editor) => editor.inOrder(() => editor.setMeasuring(true), false, "tool"),
  },
  {
    act: "Plan follows a panel choice",
    mode: "select",
    selected: 0,
    clicked: true,
    taken: (editor) => editor.putDownTrack(),
  },
])(
  "puts the track down at once when $act while the engine checks the next piece beside a table seam",
  async ({ mode, selected, clicked, taken }) => {
    const frames: FrameRequestCallback[] = [];
    const { editor, backend, container } = await editorAnsweredByMessage(frames);
    const settled = () => answeredBetweenFrames(editor, frames);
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
    const offered = editor.snapshot().track?.extend != null;
    if (clicked) editor.selectTrackChoice((editor.snapshot().track?.extend?.index ?? 0) + 1);
    else editor.cycleTrackChoice(1);
    const checking = editor.layoutWaiting();
    taken(editor, laid);
    const now = { mode: editor.snapshot().mode, selected: editor.selectedPlacements().length };
    await settled();

    expect({ offered, checking, now, later: editor.snapshot().mode }).toEqual({
      offered: true,
      checking: true,
      now: { mode, selected },
      later: mode,
    });
  },
  TIMEOUT_MS,
);

async function gapBesideSeam() {
  const frames: FrameRequestCallback[] = [];
  const started = await editorAnsweredByMessage(frames);
  const { editor, backend, container } = started;
  const settled = () => answeredBetweenFrames(editor, frames);
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: -2560, minZ: -1280, maxX: 320, maxZ: 1280 });
  await settled();
  plans.drawTable({ minX: 320, minZ: -1280, maxX: 2880, maxZ: 1280 });
  await settled();
  const run = await importUsersBricks(editor, "my-run-with-a-gap.ldr", [
    "1 16 -640 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  ]);
  await placeAt(editor, backend, run, 0, 0);
  await settled();
  editor.chooseItem(null);
  await settled();
  const drawing = container.get(TRACK_WORLD).drawing();
  if (!drawing) throw new Error("no track drawing");
  const closuresPending = () => {
    try {
      drawing.loops();
      return false;
    } catch (error) {
      if (isLayoutPending(error)) return true;
      throw error;
    }
  };
  const untilClosuresPending = async () => {
    for (let frame = 0; frame < 500 && !closuresPending(); frame++) {
      for (const next of frames.splice(0)) next(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return closuresPending();
  };
  const hoverGap = async () => {
    await settled();
    const [gap] = editor.snapshot().track?.loops.closures ?? [];
    if (!gap) throw new Error("no closure is offered for the gap");
    editor.previewTrackLoop(gap.key);
    return editor.layoutWaiting();
  };
  return { ...started, settled, untilClosuresPending, hoverGap };
}

it.each<{
  readonly when: string;
  readonly hover: boolean;
  readonly mode: string;
  readonly taken: (editor: IEditor) => void;
}>([
  {
    when: "Measure follows a gap scan",
    hover: false,
    mode: "measure",
    taken: (editor) => editor.inOrder(() => editor.setMeasuring(true), false, "tool"),
  },
  {
    when: "Plan follows a gap scan",
    hover: false,
    mode: "select",
    taken: (editor) => editor.putDownTrack(),
  },
  {
    when: "Measure follows a gap hover",
    hover: true,
    mode: "measure",
    taken: (editor) => editor.inOrder(() => editor.setMeasuring(true), false, "tool"),
  },
  {
    when: "Plan follows a gap hover",
    hover: true,
    mode: "select",
    taken: (editor) => editor.putDownTrack(),
  },
])(
  "puts the track down at once when $when the engine is still checking",
  async ({ hover, mode, taken }) => {
    const { editor, settled, untilClosuresPending, hoverGap } = await gapBesideSeam();
    editor.chooseItem(STRAIGHTS);
    const checking = hover ? await hoverGap() : await untilClosuresPending();
    taken(editor);
    const now = editor.snapshot().mode;
    await settled();

    expect({ checking, now, later: editor.snapshot().mode }).toEqual({
      checking: true,
      now: mode,
      later: mode,
    });
  },
  TIMEOUT_MS,
);

const CROSSOVER = "track-blueprint:crossover:ldraw:74746@8";

it(
  "leaves a dropped track blueprint behind when Escape follows Measure during a gap scan",
  async () => {
    const { editor, container, settled, untilClosuresPending } = await gapBesideSeam();
    editor.chooseItem(CROSSOVER);
    const held = editor.snapshot().track?.held != null;
    const checking = await untilClosuresPending();
    editor.inOrder(() => editor.setMeasuring(true), false, "tool");
    const measuring = editor.snapshot().mode;
    const camera = container.get(EDITOR_CAMERA);
    editor.inOrder(() => runEditorAction(editor, camera, "select-tool", 0), false, "cancel");
    await settled();

    expect({ held, checking, measuring, after: editor.snapshot().mode }).toEqual({
      held: true,
      checking: true,
      measuring: "measure",
      after: "select",
    });
  },
  TIMEOUT_MS,
);

it.each<{
  readonly next: string;
  readonly taken: (started: Started) => void;
}>([
  { next: "a track blueprint is picked up", taken: ({ editor }) => editor.chooseItem(CROSSOVER) },
  {
    next: "a drag toward an open end starts",
    taken: ({ editor, backend }) => {
      editor.dragStart(0, 0);
      backend.aim(160, 0);
      editor.dragMove(0, 0);
    },
  },
])(
  "keeps the new preview when $next while a next piece clicked in the track panel is still being checked",
  async ({ taken }) => {
    const shown = async (clicked: boolean) => {
      const started = await gapBesideSeam();
      const { editor, backend, settled } = started;
      const scene: ISceneBackend = backend;
      const ghost = vi.spyOn(scene, "setGhost");
      const ends = vi.spyOn(scene, "setTrackEnds");
      await chosen(editor, STRAIGHTS);
      backend.aim(-160, 0);
      editor.pointerMove(0, 0);
      await settled();
      taken(started);
      await settled();
      editor.dragCancel();
      await chosen(editor, STRAIGHTS);
      backend.aim(-160, 0);
      editor.pointerMove(0, 0);
      await settled();
      const offered = editor.snapshot().track?.extend;
      if (!offered) throw new Error("no next piece is offered");
      if (clicked) editor.selectTrackChoice(offered.index + 1);
      const checking = clicked ? editor.layoutWaiting() : true;
      taken(started);
      await settled();
      return {
        checking,
        ghost: ghost.mock.calls.at(-1)?.[0]?.count ?? 0,
        targets: (ends.mock.calls.at(-1)?.[0] ?? [])
          .filter((end) => end.kind === "target")
          .map((end) => [end.xLdu, end.zLdu]),
      };
    };
    const plain = await shown(false);

    expect(plain.targets).toHaveLength(1);
    expect(await shown(true)).toEqual(plain);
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

it("leaves a standing train as it's drawn when track elsewhere is laid, deleted or brought back, and draws it anew where it goes when its own track moves", async () => {
  const started = await editorAnsweredByMessage();
  const { editor, backend } = started;
  await layStraights(started);
  editor.chooseItem(null);
  await placeAt(editor, backend, WAGON, -320, 0);
  await answered(editor);
  const scene: ISceneBackend = backend;
  const posed: number[] = [];
  const drawn = [vi.spyOn(scene, "setVehicle"), vi.spyOn(scene, "deleteVehicle")];
  vi.spyOn(scene, "setVehiclePose").mockImplementation(
    (_vehicle, _x, _y, z) => void posed.push(Math.round(z)),
  );
  const drawnBy = async (act: () => void) => {
    for (const calls of drawn) calls.mockClear();
    act();
    await answered(editor);
    return drawn.reduce((sum, calls) => sum + calls.mock.calls.length, 0);
  };
  await aimStraights(started, FAR_FROM_ROADS_LDU);
  const laid = await drawnBy(() => editor.dragEnd(0, 0, 0));
  await chosen(editor, null);
  backend.aim(-320, FAR_FROM_ROADS_LDU);
  editor.click(0, 0, 0);
  await answered(editor);
  const deleted = await drawnBy(() => editor.deleteSelection(0));
  const undone = await drawnBy(() => editor.undo(0));
  const stood = posed.length;
  editor.selectAll();
  await answered(editor);
  const moved = await drawnBy(() => editor.moveSelectionBy(0, 40, 0));

  expect({ laid, deleted, undone, stood, moved: moved > 0, at: [...new Set(posed)] }).toEqual({
    laid: 0,
    deleted: 0,
    undone: 0,
    stood: 0,
    moved: true,
    at: [40],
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

const LOW_TUNNEL = [
  ...[-120, 120].flatMap((z) =>
    [-24, -48, -72].map((y) => `1 4 0 ${y} ${z} 1 0 0 0 1 0 0 0 1 3001.dat`),
  ),
  "1 72 0 -80 0 1 0 0 0 1 0 0 0 1 3027.dat",
];
const PLATFORMS = [
  ...[-120, 120].flatMap((z) =>
    [-24, -48].map((y) => `1 4 0 ${y} ${z} 1 0 0 0 1 0 0 0 1 3001.dat`),
  ),
  "1 4 0 -72 120 -1 0 0 0 1 0 0 0 -1 3039.dat",
  "1 4 0 -72 -120 1 0 0 0 1 0 0 0 1 3039.dat",
];
const INTO_TUNNEL = "10014-1 Caboose would run into my-low-tunnel.ldr";

async function heldTrainBeside(
  name: string,
  model: ReadonlyArray<string>,
  beforeWagon: (started: Started) => void = () => undefined,
): Promise<Started> {
  const started = await editorAnsweredByMessage();
  const { editor, backend } = started;
  await layStraights(started);
  const placed = await importUsersBricks(editor, name, model);
  await placeAt(editor, backend, placed, 0, 0);
  await answered(editor);
  beforeWagon(started);
  await placeAt(editor, backend, WAGON, -640, 0);
  await answered(editor);
  editor.chooseItem(null);
  editor.click(0, 0, 0);
  editor.selectDragStart(0, 0, false);
  await answered(editor);
  return started;
}

it(
  "moves a dragged train along with the mouse past a model and says it would run into it",
  async () => {
    const { editor, backend } = await heldTrainBeside("my-low-tunnel.ldr", LOW_TUNNEL);
    const scene: ISceneBackend = backend;
    const ghosts = vi.spyOn(scene, "placeGhost");
    const dragged = [];
    for (const x of [-560, -80, 80]) {
      backend.aim(x, 0);
      editor.pointerMove(0, 0);
      editor.selectDragMove(0, 0);
      const ghost = ghosts.mock.lastCall?.[0];
      await answered(editor);
      const { gesture } = editor.snapshot();
      dragged.push({ x, ghost, refusal: gesture?.kind === "train" ? gesture.refusal : undefined });
    }

    expect(dragged).toEqual([
      { x: -560, ghost: -560, refusal: null },
      { x: -80, ghost: -80, refusal: INTO_TUNNEL },
      { x: 80, ghost: 80, refusal: INTO_TUNNEL },
    ]);
  },
  TIMEOUT_MS,
);

it.each([
  {
    name: "my-low-tunnel.ldr",
    model: LOW_TUNNEL,
    at: -640,
    refusal: `Can't move it there. ${INTO_TUNNEL}`,
    shapes: "loaded",
    before: "the engine answers",
  },
  {
    name: "my-platforms.ldr",
    model: PLATFORMS,
    at: -80,
    refusal: null,
    shapes: "loaded",
    before: "the engine answers",
  },
  {
    name: "my-platforms.ldr",
    model: PLATFORMS,
    at: -80,
    refusal: null,
    shapes: "loading",
    before: "its part shapes load",
  },
])(
  "drops a train let go beside $name before $before where the check says it may stand",
  async ({ name, model, at, refusal, shapes }) => {
    const gate = Promise.withResolvers<void>();
    disposals.push(() => gate.resolve());
    const { editor, backend, container } = await heldTrainBeside(name, model, (started) => {
      if (shapes !== "loading") return;
      const fetcher = started.container.get(ASSET_FETCHER);
      const bytes = fetcher.bytes.bind(fetcher);
      fetcher.bytes = async (path) => {
        const content = await bytes(path);
        if (path.includes("/mesh-pack-")) await gate.promise;
        return content;
      };
    });
    if (shapes === "loaded") {
      const catalog = container.get(PLACEABLE_CATALOG);
      await catalog.loadPartSolids(new Set(catalog.parts().map((_, index) => index)));
      await answered(editor);
    }
    backend.aim(-80, 0);
    editor.pointerMove(0, 0);
    editor.selectDragMove(0, 0);
    const moving = editor.layoutWaiting();
    editor.selectDragEnd(0, 0, 0);
    const state = () => {
      const { gesture, selection, selectionRefusal } = editor.snapshot();
      const box = selection?.members[0]?.box;
      return {
        gesture,
        at: box && Math.round((box.minX + box.maxX) / 2),
        refusal: selectionRefusal,
      };
    };
    if (shapes === "loading") await new Promise((resolve) => setTimeout(resolve, 50));
    const waiting = shapes === "loaded" ? moving : editor.layoutWaiting();
    const held = state();
    expect({ ...held, gesture: held.gesture?.kind ?? null }).toEqual({
      gesture: "train",
      at: -640,
      refusal: null,
    });
    gate.resolve();
    await answered(editor);

    expect({ waiting, ...state() }).toEqual({ waiting: true, gesture: null, at, refusal });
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

it("tells the search for track ends only about the pieces an edit changed", async () => {
  const started = await editorAnsweredByMessage();
  const { editor, backend, container } = started;
  await layStraights(started);
  const connectors = vi.spyOn(container.get(LAYOUT_LINK), "connectors");
  const hoverAt = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await answered(editor);
  };
  const told = async (act: () => void) => {
    connectors.mockClear();
    act();
    await answered(editor);
    await hoverAt(500, 0);
    return connectors.mock.calls.flatMap(([call]) => {
      if (call.op === "hold") return [];
      if (call.op === "clear") return ["clear"];
      return [`${call.words.length === 0 ? "lift" : "place"} ${call.placement}`];
    });
  };
  editor.chooseItem(null);
  await chosen(editor, "track-piece:ldraw:74746");
  const pieces = editor.dump().laidTrack.length;
  await hoverAt(500, 0);
  const laid = await told(() => editor.click(0, 0, 0));
  const undone = await told(() => editor.undo(0));

  expect({ pieces, laid, undone }).toEqual({ pieces: 4, laid: ["place 4"], undone: ["lift 4"] });
}, 120_000);

it(
  "works out the crossing of a road and the track over it once when they move, turn or come back together",
  async () => {
    const started = await editorAnsweredByMessage();
    const { editor, backend, container } = started;
    const road = await importUsersBricks(editor, "my-road.ldr", [
      "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
    ]);
    await layStraights(started);
    editor.setPlacementMode("precise");
    await placeAt(editor, backend, road, -480, 0);
    await answered(editor);
    const world = container.get(TRACK_WORLD);
    const crossings = vi.spyOn(LevelCrossings.prototype, "crossings");
    const workedOutBy = async (act: () => void) => {
      const known = new Set(crossings.mock.results.map(({ value }) => value));
      crossings.mockClear();
      act();
      await answered(editor);
      const found = new Set(crossings.mock.results.map(({ value }) => value));
      return {
        tracks: world.crossings().map(({ crossing }) => crossing.tracks.length),
        ramps: world.crossings().map(({ ramps }) => ramps.length),
        times: [...found].filter((value) => !known.has(value)).length,
      };
    };
    await chosen(editor, null);
    editor.selectAll();
    await answered(editor);
    const nudged = await workedOutBy(() => editor.moveSelectionBy(0, 40, 0));
    const turned = await workedOutBy(() => editor.rotate(0));
    const undone = await workedOutBy(() => editor.undo(0));
    crossings.mockRestore();

    const once = { tracks: [3], ramps: [4], times: 1 };
    expect({ nudged, turned, undone }).toEqual({ nudged: once, turned: once, undone: once });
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

type TrainView = "hidden" | "visible";

async function undoWithSelectedTrain(
  started: Awaited<ReturnType<typeof customTrainsAfterSetup>>,
  view: TrainView,
): Promise<void> {
  const { editor, press } = started;
  if (view === "visible") {
    press("z", true);
  } else {
    await undoMoveAndKeepFirstTrain(started);
  }
  const snapshot = editor.snapshot();
  expect({
    visible: snapshot.selection?.members.map((member) => member.kind) ?? null,
    retained: snapshot.pendingTrains?.length ?? 0,
  }).toEqual(
    view === "visible" ? { visible: ["train"], retained: 0 } : { visible: null, retained: 1 },
  );
}

async function undoMoveAndKeepFirstTrain(
  started: Awaited<ReturnType<typeof customTrainsAfterSetup>>,
): Promise<void> {
  const { editor, backend, press } = started;
  backend.aim(-800, 0);
  editor.click(0, 0, 0);
  await answered(editor);
  expect(editor.selectTrackPath(0, 0, "run")).toBe(true);
  backend.aim(-300, 0);
  editor.toggleSelected(0, 0);
  await answered(editor);
  expect(
    editor
      .snapshot()
      .selection?.members.map((member) => member.kind)
      .toSorted(),
  ).toEqual(["track", "track", "track", "track", "train"]);
  editor.moveSelectionBy(0, 80, 0);
  await answered(editor);
  press("z", true);
  for (const x of [-800, -480, -160, 160]) {
    backend.aim(x, 0);
    editor.toggleSelected(0, 0);
  }
}

it.each<TrainView>(["hidden", "visible"])(
  "deletes only the selected train when Delete follows an undo before the worker answers (%s train)",
  async (view) => {
    const started = await customTrainsAfterSetup();
    const { editor, press, outcomes } = started;
    const selected = editor.snapshot().selection;
    expect(selected?.members.map((member) => member.kind)).toEqual(["train"]);
    const before = editor.dump();
    await undoWithSelectedTrain(started, view);
    press("Delete");
    expect(editor.snapshot().trains).toHaveLength(2);
    await answered(editor);
    const after = editor.dump();
    expect(editor.snapshot().trains).toHaveLength(1);
    expect(after.placements.refId).toEqual(before.placements.refId);
    expect([...new Set(after.laidTrack.map(({ position }) => Number(position[4])))]).toEqual(
      view === "hidden"
        ? [0, SECOND_LINE_LDU / STUD_LDU, 4000 / STUD_LDU]
        : [0, SECOND_LINE_LDU / STUD_LDU],
    );
    expect(editor.snapshot().selection).toBeNull();

    editor.selectAll();
    await answered(editor);
    const remaining = editor
      .snapshot()
      .selection?.members.filter((member) => member.kind === "train");
    expect(remaining).toHaveLength(1);
    expect(remaining?.[0]?.box.minZ).toBeGreaterThan(SECOND_LINE_LDU / 2);
    await layStraights(started, 5000);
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

const TRAIN_COMMANDS = [
  { key: "r", ctrl: false, shift: false },
  { key: "r", ctrl: false, shift: true },
  { key: "d", ctrl: true, shift: false },
  { key: "f", ctrl: false, shift: false },
  { key: "c", ctrl: true, shift: false },
  { key: "ArrowRight", ctrl: false, shift: false },
  { key: "g", ctrl: true, shift: false },
  { key: "g", ctrl: true, shift: true },
];

it.each(
  (["hidden", "visible"] as const).flatMap((view) =>
    TRAIN_COMMANDS.map((command) => ({ ...command, view })),
  ),
)(
  "applies $key (Ctrl $ctrl, Shift $shift) to a selected $view train whose view waits for the worker",
  async ({ key, ctrl, shift, view }) => {
    const run = async (wait: boolean) => {
      const started = await customTrainsAfterSetup();
      const { editor, container, press, outcomes } = started;
      const camera = container.get(EDITOR_CAMERA);
      const focused = vi.spyOn(camera, "focus");
      await undoWithSelectedTrain(started, view);
      const pending =
        view === "hidden"
          ? editor.snapshot().selection === null && editor.snapshot().pendingTrains?.length === 1
          : editor
              .snapshot()
              .selection?.members.map((member) => member.kind)
              .join() === "train";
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

it.each<TrainView>(["hidden", "visible"])(
  "deletes the train that was selected when Delete was pressed, even if the selection changes while waiting (%s train)",
  async (view) => {
    const started = await customTrainsAfterSetup();
    const { editor, backend, press } = started;
    await undoWithSelectedTrain(started, view);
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
  "offers the next piece at the end of a line drawn on a table with a finger",
  async () => {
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
    editor.pointerLeave(true);
    await settled();
    const { track } = editor.snapshot();
    const offered = { pieces: track?.pieces, goesOn: track?.extend?.continuing };
    editor.extendTrack("left", 0);
    await settled();

    expect({ offered, added: editor.snapshot().track?.pieces }).toEqual({
      offered: { pieces: 3, goesOn: true },
      added: 4,
    });
  },
  TIMEOUT_MS,
);

async function yardWithALoop() {
  const frames: FrameRequestCallback[] = [];
  const { editor, backend } = await editorAnsweredByMessage(frames);
  const settled = () => answeredBetweenFrames(editor, frames);
  const yard = await importUsersBricks(editor, "my-yard.ldr", [
    "1 72 -800 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 72 -480 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 72 800 0 320 1 0 0 0 1 0 0 0 1 74746.dat",
  ]);
  await placeAt(editor, backend, yard, 0, 0);
  await settled();
  await chosen(editor, STRAIGHTS);
  await settled();
  const [closure] = editor.snapshot().track?.loops.closures ?? [];
  if (!closure) throw new Error("no loop to close");
  return { editor, backend, settled, closure };
}

it(
  "shows how a loop would close when the engine is still checking the closing track",
  async () => {
    const { editor, settled, closure } = await yardWithALoop();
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
  "keeps a held track piece drawn when the pointer passes over a way to close a loop",
  async () => {
    const { editor, backend, settled, closure } = await yardWithALoop();
    const scene: ISceneBackend = backend;
    const ghosts = vi.spyOn(scene, "setGhost");
    const ends = vi.spyOn(scene, "setTrackEnds");
    const drawn = () => ({
      ghost: ghosts.mock.lastCall?.[0]?.count ?? 0,
      ends: ends.mock.lastCall?.[0].map(({ kind }) => kind),
    });
    await chosen(editor, "track-piece:ldraw:74746");
    for (const z of [SECOND_LINE_LDU, closure.from.zLdu]) {
      backend.aim(closure.from.xLdu, z);
      editor.pointerMove(0, 0);
      await settled();
    }
    const held = drawn();
    editor.previewTrackLoop(closure.key);
    editor.previewTrackLoop(null);
    await settled();

    expect(held.ghost).toBe(1);
    expect(held.ends).toContain("target");
    expect(drawn()).toEqual(held);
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
