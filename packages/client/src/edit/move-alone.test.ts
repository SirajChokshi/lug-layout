import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import {
  EDITOR_CAMERA,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  OUTCOMES,
  PLAN_TRACK_HEIGHTS,
} from "../tokens.ts";
import { importUsersBricks, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const STUD = 20;
const TIMEOUT_MS = 120_000;
const HINT = " · Ctrl- or Cmd-drag to leave what's on it";
const CANOPY = [
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 1 40 -56 0 1 0 0 0 1 0 0 0 1 3795.dat",
  "1 1 80 -64 0 1 0 0 0 1 0 0 0 1 3795.dat",
  "1 1 120 -72 0 1 0 0 0 1 0 0 0 1 3795.dat",
];
const WALL = [0, 1, 2, 3, 4].flatMap((level) =>
  [-60, -20, 20, 60].map((z) => `1 14 0 ${-24 * level} ${z} 1 0 0 0 1 0 0 0 1 3003.dat`),
);

const disposals: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

function plates(count: number, part: string): ReadonlyArray<string> {
  return Array.from({ length: count }, (_, k) => `1 4 0 ${-8 * k} 0 1 0 0 0 1 0 0 0 1 ${part}.dat`);
}

async function slowWorkerEditor() {
  const frames: FrameRequestCallback[] = [];
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const { container, editor, backend } = await startAimedEditor((bound) => {
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  disposals.push(() => editor.dispose());
  const busy = () => editor.layoutWaiting() || editor.queuedEditsWaiting?.() === true;
  const settled = async (): Promise<void> => {
    const until = performance.now() + 30_000;
    for (let quiet = 0; quiet < 12 && performance.now() < until; quiet++) {
      for (const frame of frames.splice(0)) frame(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 4));
      if (busy()) quiet = 0;
    }
    expect(busy()).toBe(false);
  };
  const stand = async (item: string, x: number, z: number): Promise<void> => {
    await chosen(editor, item);
    await settled();
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settled();
    editor.click(0, 0, 0);
    await settled();
    editor.chooseItem(null);
  };
  const select = async (item: string): Promise<void> => {
    const [copy] = editor.placedCopies(new Set([item]));
    if (!copy) throw new Error(`${item} isn't placed`);
    editor.selectPlacements([copy.key]);
    await settled();
  };
  const drag = async (
    [x, z]: readonly [number, number],
    [toX, toZ]: readonly [number, number],
    alone = false,
  ): Promise<void> => {
    backend.aim(x, z);
    editor.selectDragStart(0, 0, alone);
    await settled();
    backend.aim(toX, toZ);
    editor.selectDragMove(0, 0);
    await settled();
    editor.selectDragEnd(0, 0, 0);
    await settled();
  };
  const poses = () => {
    const { placements } = editor.dump();
    return placements.x.map((x, i) => `${x},${placements.z[i]}`).toSorted();
  };
  const refusedOnce = async (move: () => unknown) => {
    editor.dismissSelectionNotes();
    const before = editor.refusedClicks;
    await move();
    await settled();
    const said = container.get(OUTCOMES).latest()?.text;
    return {
      refusals: editor.refusedClicks - before,
      refusal: editor.snapshot().selectionRefusal,
      headline: said?.headline,
      hinted: said?.detail?.endsWith(HINT) === true,
      poses: poses(),
    };
  };
  return { container, editor, backend, settled, stand, select, drag, poses, refusedOnce };
}

it(
  "offers to Ctrl-drag a baseplate alone when the layout worker answers later and only a user's own canopy on it stops a nudge, a typed move or a drag",
  async () => {
    const { editor, backend, settled, stand, select, drag, poses, refusedOnce } =
      await slowWorkerEditor();
    const canopy = await importUsersBricks(editor, "my-canopy.ldr", CANOPY);
    const wall = await importUsersBricks(editor, "my-wall.ldr", WALL);
    await stand(BASEPLATE, 0, 0);
    await stand(BASEPLATE, 640, 0);
    await stand(canopy, 300, 0);
    await stand(wall, 360, 100);
    await select(BASEPLATE);
    const built = ["0,0", "300,0", "360,100", "640,0"];
    const offered = {
      refusals: 1,
      refusal: `Can't move it there. my-canopy: overlaps my-wall${HINT}`,
      headline: "Can't move",
      hinted: true,
      poses: built,
    };
    expect(poses()).toEqual(built);

    expect(await refusedOnce(() => editor.moveSelectionBy(0, STUD, 0))).toEqual(offered);
    expect(await refusedOnce(() => editor.moveSelectionTo(0, 2, 0))).toEqual(offered);
    expect(await refusedOnce(() => drag([-200, -200], [-200, -100]))).toEqual(offered);
    expect(await refusedOnce(() => editor.moveSelectionBy(STUD, 0, 0))).toMatchObject({
      refusals: 1,
      headline: "Can't move",
      hinted: false,
      poses: built,
    });
    await drag([-200, -200], [-200, -100], true);
    expect(poses()).toEqual(["0,100", "300,0", "360,100", "640,0"]);

    editor.undo(0);
    await settled();
    await stand(BASEPLATE, -640, 0);
    backend.aim(-200, -200);
    editor.click(0, 0, 0);
    await settled();
    backend.aim(-640, 0);
    editor.toggleSelected(0, 0);
    await settled();
    expect(await refusedOnce(() => editor.moveSelectionBy(0, STUD, 0))).toEqual({
      ...offered,
      refusal: `Can't move them there. my-canopy: overlaps my-wall${HINT}`,
      poses: ["-640,0", ...built],
    });
  },
  TIMEOUT_MS,
);

it(
  "offers no Ctrl-drag when the chosen plan level would refuse a user's own pad alone too",
  async () => {
    const { container, editor, settled, stand, select, drag, refusedOnce } =
      await slowWorkerEditor();
    const pad = await importUsersBricks(editor, "my-pad.ldr", plates(6, "3035"));
    const deck = await importUsersBricks(editor, "my-deck.ldr", plates(1, "3031"));
    const brick = await importUsersBricks(editor, "my-brick.ldr", [
      "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    ]);
    const stack = await importUsersBricks(editor, "my-stack.ldr", plates(9, "3035"));
    await stand(pad, 0, 0);
    await stand(deck, 40, 0);
    await stand(brick, 40, 0);
    await stand(stack, 400, 0);
    await stand(brick, 400, 0);
    const heights = container.get(PLAN_TRACK_HEIGHTS);
    container.get(EDITOR_CAMERA).setMode("plan");
    await settled();
    heights.choose(0);
    await select(pad);

    const refused = {
      refusals: 1,
      refusal: "Can't move it there. Nothing on On the table under the pointer",
      headline: "Can't move",
      hinted: false,
      poses: ["0,0", "40,0", "40,0", "400,0", "400,0"],
    };
    expect(await refusedOnce(() => drag([-60, 0], [340, 0]))).toEqual(refused);
    expect(await refusedOnce(() => drag([-60, 0], [340, 0], true))).toEqual(refused);
  },
  TIMEOUT_MS,
);
