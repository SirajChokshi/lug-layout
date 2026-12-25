import { STUD_LDU } from "@brr/math";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { placeAt, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { InThreadSim } from "../sim/in-thread-sim.test-support.ts";
import { EDITOR_CAMERA, SIM_CLIENT, TRAIN_PLAY } from "../tokens.ts";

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
const GLIDE_MS = 5000;
const TIMEOUT_MS = 120_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function playableWorld() {
  const { container, editor, backend } = await startAimedEditor((bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    bound.rebind(SIM_CLIENT).toConstantValue(new InThreadSim());
  });
  await chosen(editor, TRACK);
  backend.aim(-HALF_LINE_LDU, 0);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  backend.aim(HALF_LINE_LDU, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  editor.dropTrackEnd();
  await placeAt(editor, backend, LOCOMOTIVE, 0, 0);
  await chosen(editor, null);
  await vi.waitFor(() =>
    expect(editor.snapshot()).toMatchObject({ unsavedEdits: false, world: { save: "saved" } }),
  );
  const world = editor.snapshot().world?.id ?? "";
  return { editor, world, play: container.get(TRAIN_PLAY), camera: container.get(EDITOR_CAMERA) };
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
