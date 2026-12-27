import { LevelCrossings, TrackGraph } from "@brr/domain";
import type { ISceneBackend } from "@brr/render";
import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_LINK, LAYOUT_WORKER, TRACK_WORLD } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { TrackBands } from "./track-bands.ts";
import type { TurnDirection } from "./turn.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const SECOND_LINE_LDU = 2000;
const FAR_FROM_ROADS_LDU = 6000;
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

it("works the engine's joints into the track once when they arrive and keeps the track's collision outlines", async () => {
  const started = await editorAnsweredByMessage();
  const { editor, backend } = started;
  const road = await importUsersBricks(editor, "my-road.ldr", [
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
  ]);
  await layStraights(started);
  editor.setPlacementMode("precise");
  await placeAt(editor, backend, road, -480, 0);
  await answered(editor);
  editor.chooseItem(null);
  const joined = vi.spyOn(TrackGraph, "fromNetwork");
  const regathered = vi.spyOn(TrackBands.prototype, "changed");
  disposals.push(() => {
    joined.mockRestore();
    regathered.mockRestore();
  });
  const counted = async (act: () => void) => {
    joined.mockClear();
    regathered.mockClear();
    act();
    await answered(editor);
    return {
      pieces: editor.dump().laidTrack.length,
      joined: joined.mock.calls.length,
      regathered: regathered.mock.calls.length,
    };
  };
  backend.aim(320, 0);
  editor.click(0, 0, 0);
  await answered(editor);
  const deleted = await counted(() => editor.deleteSelection(0));
  const undone = await counted(() => editor.undo(0));

  expect({ deleted, undone }).toEqual({
    deleted: { pieces: 3, joined: 2, regathered: 1 },
    undone: { pieces: 4, joined: 2, regathered: 1 },
  });
}, 120_000);
