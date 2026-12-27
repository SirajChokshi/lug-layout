import { PLATE_LDU, STUD_LDU } from "@brr/math";
import { INDEXED_DB, WORLD_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import { placeAt, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { InThreadSim } from "../sim/in-thread-sim.test-support.ts";
import { EDITOR_CAMERA, RAIL_YARD, SIM_CLIENT, TRAIN_PLAY, WORLD_SESSION } from "../tokens.ts";

const TRACK = trackToolId("ldraw:74746");
const LOCOMOTIVE = "omr:10133-1";
const HALF_LINE_LDU = 48 * STUD_LDU;
const LEFT_VIEW = {
  targetX: 9000,
  targetY: 0,
  targetZ: 9000,
  distance: 4000,
  yaw: 1,
  pitch: 0.8,
};
const HOME_VIEW = { ...LEFT_VIEW, targetX: 0, targetZ: 0 };
const GLIDE_MS = 5000;
const FRAME_MS = 1000 / 60;
const FULL_SPEED_LDU_PER_S = 400;
const VIADUCT_PLATES = 45;
const CLOSE_LDU = 1500;
const FRAMES_TO_SETTLE = 180;
const TIMEOUT_MS = 120_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function playableWorld(raisedPlates = 0) {
  const sim = new InThreadSim();
  const { container, editor, backend } = await startAimedEditor((bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    bound.rebind(SIM_CLIENT).toConstantValue(sim);
  });
  await chosen(editor, TRACK);
  editor.setTrackBuildPiers(false);
  editor.raiseTrack(raisedPlates);
  backend.aim(-HALF_LINE_LDU, 0);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  backend.aim(HALF_LINE_LDU, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  editor.dropTrackEnd();
  await placeAt(editor, backend, LOCOMOTIVE, 0, 0);
  await chosen(editor, null);
  const saveSettled = (): boolean => {
    const snapshot = editor.snapshot();
    return (
      (!snapshot.unsavedEdits && snapshot.world?.save === "saved") ||
      snapshot.world?.save === "failed"
    );
  };
  if (!saveSettled()) {
    await new Promise<void>((resolve) => {
      const stop = editor.subscribe(() => {
        if (!saveSettled()) return;
        stop();
        resolve();
      });
    });
  }
  expect(editor.snapshot()).toMatchObject({ unsavedEdits: false, world: { save: "saved" } });
  const world = editor.snapshot().world?.id ?? "";
  const play = container.get(TRAIN_PLAY);
  const camera = container.get(EDITOR_CAMERA);
  return { container, sim, editor, world, play, camera, yard: container.get(RAIL_YARD) };
}

function drawnFrames(sim: InThreadSim, camera: IEditorCamera): (count: number) => void {
  let due: FrameRequestCallback[] = [];
  let nowMs = performance.now();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => due.push(callback));
  return (count) => {
    for (let frame = 0; frame < count; frame++) {
      sim.advance(1);
      nowMs += FRAME_MS;
      const callbacks = due;
      due = [];
      for (const callback of callbacks) callback(nowMs);
      camera.frame(nowMs);
    }
  };
}

it(
  "stops Play when another world opens, so no train of the world it ran in drives on over the new one",
  async () => {
    const { editor, play } = await playableWorld();
    await play.start();
    const before = { status: play.snapshot().status, trains: play.snapshot().trains.length };
    expect(await editor.newWorld("Second")).toBe(true);
    const { status, trains } = play.snapshot();
    expect({ before, after: { status, trains: trains.length } }).toEqual({
      before: { status: "running", trains: 1 },
      after: { status: "idle", trains: 0 },
    });
  },
  TIMEOUT_MS,
);

it(
  "leaves Play's no-track message behind when a world with a train opens, showing that world from its own view instead of flying back to where Play was entered",
  async () => {
    const { editor, world, play, camera } = await playableWorld();
    expect(await editor.newWorld("Second")).toBe(true);
    camera.restoreView(LEFT_VIEW);
    await play.start();
    const before = play.snapshot().status;
    expect(await editor.openWorld(world)).toBe(true);
    const opened = camera.savedView();
    play.stop();
    camera.frame(performance.now());
    camera.frame(performance.now() + GLIDE_MS);
    expect({ before, after: play.snapshot().status, view: camera.savedView() }).toEqual({
      before: "empty",
      after: "idle",
      view: opened,
    });
    await play.start();
    expect(play.snapshot()).toMatchObject({ status: "running", trains: [{}] });
  },
  TIMEOUT_MS,
);

it.each(["cab", "chase"] as const)(
  "keeps the %s camera looking the way the train runs when it runs off an open end at full speed",
  async (mode) => {
    const { sim, play, camera } = await playableWorld();
    const draw = drawnFrames(sim, camera);
    await play.start();
    play.setDerailAtOpenEnds(true);
    play.setCamera(mode);
    play.drive(FULL_SPEED_LDU_PER_S);
    draw(1);
    const setOff = Math.sign(Math.cos(camera.savedView().yaw));
    const lookedBack: number[] = [];
    for (let tick = 0; tick < 600; tick++) {
      draw(1);
      if (Math.sign(Math.cos(camera.savedView().yaw)) !== setOff) lookedBack.push(tick);
    }
    play.chooseDriven(0);
    expect({ derailed: play.snapshot().bogiesOffTrack > 0, lookedBack }).toEqual({
      derailed: true,
      lookedBack: [],
    });
  },
  TIMEOUT_MS,
);

it.each(["orbit", "plan"] as const)(
  "saves the view Play was entered from while its camera goes with the train, so a tab closed in Play opens the world where the builder left it, entered from the %s view",
  async (viewMode) => {
    const { container, sim, play, camera } = await playableWorld();
    camera.restoreView(LEFT_VIEW);
    camera.setMode(viewMode);
    camera.frame(performance.now());
    camera.frame(performance.now() + GLIDE_MS);
    const left = camera.storedView();
    const draw = drawnFrames(sim, camera);
    await play.start();
    play.setCamera("cab");
    draw(FRAMES_TO_SETTLE);
    const save = vi.spyOn(container.get(WORLD_REPOSITORY), "save");
    container.get(WORLD_SESSION).pollCamera();
    await vi.waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 10_000 });
    const saved = save.mock.lastCall?.[1].header.view;
    play.stop();
    draw(FRAMES_TO_SETTLE);
    expect({ saved, afterPlay: camera.storedView() }).toEqual({ saved: left, afterPlay: left });
    camera.restoreView(HOME_VIEW);
    expect(camera.storedView()).not.toEqual(left);
  },
  TIMEOUT_MS,
);

it(
  "follows a zoomed-in train along a viaduct at the height of its rails, not over the ground below them",
  async () => {
    const { sim, play, camera, yard } = await playableWorld(VIADUCT_PLATES);
    const draw = drawnFrames(sim, camera);
    await play.start();
    draw(FRAMES_TO_SETTLE);
    camera.restoreView({ ...camera.savedView(), distance: CLOSE_LDU });
    play.drive(FULL_SPEED_LDU_PER_S);
    draw(FRAMES_TO_SETTLE);
    play.drive(0);
    draw(FRAMES_TO_SETTLE);
    play.chooseDriven(0);
    const { trainXLdu } = play.snapshot();
    const { targetX, targetY } = camera.savedView();
    expect({
      followed: trainXLdu > CLOSE_LDU / 4 && targetX > trainXLdu / 2,
      targetY,
    }).toEqual({
      followed: true,
      targetY: (yard.rails()?.railTopY ?? 0) + VIADUCT_PLATES * PLATE_LDU,
    });
  },
  TIMEOUT_MS,
);
