import { PROJECTED_NDC_X, PROJECTED_NDC_Y } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import type { Container } from "inversify";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { PaletteDrag } from "../catalog/palette-drag.ts";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";

const disposals: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function start() {
  const held: Array<() => void> = [];
  const answers = { holding: false };
  const frames: FrameRequestCallback[] = [];
  const worker = loopbackLayout(layoutKernelOf, () => {
    const [main, far] = messageChannelPorts({ count: 0 });
    return [
      {
        postMessage: (message, transfer) => main.postMessage(message, transfer),
        addEventListener: (type, listener) =>
          main.addEventListener(type, (event) => {
            if (answers.holding) held.push(() => listener(event));
            else listener(event);
          }),
      },
      far,
    ] as const;
  });
  const started = await startAimedEditor((bound: Container) => {
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  disposals.push(() => started.editor.dispose());
  const release = (): void => {
    answers.holding = false;
    for (const give of held.splice(0)) give();
  };
  const settled = async (): Promise<void> => {
    for (let quiet = 0; quiet < 12; quiet++) {
      for (const frame of frames.splice(0)) frame(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 4));
      if (started.editor.layoutWaiting()) quiet = 0;
    }
  };
  const aim = (x: number, z: number): void => {
    started.backend.aim(x, z);
    started.editor.pointerMove(0, 0);
  };
  const click = (x: number, z: number): void => {
    aim(x, z);
    const press = started.editor.deferPointerGesture(0, 0);
    if (press === null) started.editor.click(0, 0, 0);
    else press.end(0, 0, 0, false, false);
  };
  return {
    ...started,
    hold: () => {
      answers.holding = true;
    },
    release,
    settled,
    aim,
    click,
  };
}

function poses(editor: IEditor) {
  const { placements } = editor.dump();
  return placements.x
    .map((x, i) => [x, placements.z[i], placements.rot[i]])
    .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0));
}

const brick = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];

async function prepared() {
  const s = await start();
  const item = await importUsersBricks(s.editor, "my-plain-brick.ldr", brick);
  await placeAt(s.editor, s.backend, item, -640, 0);
  await s.settled();
  s.editor.undo(0);
  await s.settled();
  await chosen(s.editor, item);
  s.aim(0, 0);
  await s.settled();
  const input = {
    run(id: "select-tool" | "cancel" | "measure" | "undo" | "redo", time: number): void {
      switch (id) {
        case "select-tool":
          s.editor.inOrder(() => s.editor.chooseItem(null), false, "cancel");
          return;
        case "cancel":
          s.editor.inOrder(() => s.editor.cancelGesture(), false, "cancel");
          return;
        case "measure":
          s.editor.inOrder(() => s.editor.setMeasuring(true), false, "tool");
          return;
        case "undo":
          s.editor.inOrder(() => s.editor.undo(time), false, "history");
          return;
        case "redo":
          s.editor.inOrder(() => s.editor.redo(time), false, "history");
          return;
        default: {
          const exhaustive: never = id;
          throw new Error(`unhandled ${String(exhaustive)}`);
        }
      }
    },
  };
  return { ...s, item, input };
}

const actions = [
  "escape",
  "cancel",
  "put down",
  "measure",
  "tables",
  "notes",
  "undo",
  "redo",
] as const;

type Prepared = Awaited<ReturnType<typeof prepared>>;

function act(s: Prepared, action: (typeof actions)[number]): void {
  switch (action) {
    case "escape":
      s.input.run("select-tool", 0);
      break;
    case "cancel":
    case "measure":
    case "undo":
    case "redo":
      s.input.run(action, 0);
      break;
    case "put down":
      s.editor.chooseItem(null);
      break;
    case "tables":
      s.editor.setTableTool(true);
      break;
    case "notes":
      s.editor.setNoteTool("zone");
      break;
    default: {
      const exhaustive: never = action;
      throw new Error(`unhandled ${String(exhaustive)}`);
    }
  }
}

function outcome(s: Prepared) {
  const { mode, activeItem, history } = s.editor.snapshot();
  return { poses: poses(s.editor), mode, holds: activeItem !== null, history };
}

async function clickedTwiceBefore(action: (typeof actions)[number], slow: boolean) {
  const s = await prepared();
  const answered = async (): Promise<void> => (slow ? undefined : s.settled());
  if (slow) s.hold();
  s.editor.rotate(0);
  await answered();
  s.click(0, 0);
  await answered();
  s.click(320, 0);
  await answered();
  const placedAtOnce = poses(s.editor).length;
  act(s, action);
  s.release();
  await s.settled();
  return { placedAtOnce, left: outcome(s) };
}

it.each(actions)(
  "keeps the bricks clicked just before %s when the layout worker is slow, as when I wait for each",
  async (action) => {
    const waited = await clickedTwiceBefore(action, false);
    const quick = await clickedTwiceBefore(action, true);

    expect(quick).toEqual({ placedAtOnce: 0, left: waited.left });
    expect(quick.left.poses).toEqual(
      action === "undo"
        ? [[0, 0, 1]]
        : [
            [0, 0, 1],
            [320, 0, 1],
          ],
    );
  },
  120_000,
);

it.each([
  { action: "escape", placed: [0, 320] },
  { action: "undo", placed: [320] },
  { action: "redo", placed: [0, 320] },
] as const)(
  "places a click made after $action, and the one before it, in the order I made them",
  async ({ action, placed }) => {
    const s = await prepared();
    s.hold();
    s.editor.rotate(0);
    s.click(0, 0);
    act(s, action);
    if (action === "escape") s.editor.chooseItem(s.item);
    s.click(320, 0);
    s.release();
    await s.settled();
    expect(poses(s.editor).map(([x]) => x)).toEqual(placed);
  },
  120_000,
);

it("keeps waiting clicks in order when another model is picked", async () => {
  const s = await prepared();
  const other = await importUsersBricks(s.editor, "my-other-brick.ldr", brick);
  await chosen(s.editor, s.item);
  s.aim(0, 0);
  await s.settled();
  s.hold();
  s.editor.rotate(0);
  s.click(0, 0);
  s.editor.chooseItem(other);
  s.click(320, 0);
  s.release();
  await s.settled();
  expect(poses(s.editor).map(([x]) => x)).toEqual([0, 320]);
}, 120_000);

const NDC_PER_LDU = 1 / 4000;

function projectFlat(x: number, _y: number, z: number, out: Float64Array, offset: number): void {
  out[offset + PROJECTED_NDC_X] = x * NDC_PER_LDU;
  out[offset + PROJECTED_NDC_Y] = -z * NDC_PER_LDU;
}

it.each([
  ["right after Escape, while the clicks before it still wait", true, 3],
  ["to put it down", false, 2],
] as const)(
  "takes a second click on a track piece in the library %s, as when I wait for each step",
  async (_when, escapes, pieces) => {
    const piece = "track-piece:ldraw:74747";
    const laid: unknown[] = [];
    for (const waits of [true, false]) {
      const s = await start();
      Object.assign(s.backend, { projectToNdc: projectFlat });
      const step = async (run: () => void): Promise<void> => {
        run();
        if (waits) await s.settled();
      };
      await chosen(s.editor, piece);
      s.aim(0, 0);
      await s.settled();
      if (!waits) s.hold();
      await step(() => s.click(160, 320));
      await step(() => s.click(-160, 0));
      const putDown = (): void => s.editor.chooseItem(null);
      if (escapes) await step(() => s.editor.inOrder(putDown, false, "cancel"));
      await step(() => s.editor.chooseItem(piece, true));
      await step(() => s.click(960, 0));
      s.release();
      await s.settled();
      laid.push(s.editor.dump().laidTrack);
    }

    const [waited, quick] = laid;
    expect(waited).toHaveLength(pieces);
    expect(quick).toEqual(waited);
  },
  120_000,
);

it("lines an area of road plates up with the plate its first one snaps to, whether or not I wait for the snap", async () => {
  const laid: unknown[] = [];
  for (const waits of [true, false]) {
    const s = await start();
    Object.assign(s.backend, { projectToNdc: projectFlat });
    const step = async (run: () => void): Promise<void> => {
      run();
      if (waits) await s.settled();
    };
    await chosen(s.editor, "ldraw:44336p04@72");
    for (const [x, z] of [
      [0, 0],
      [640, 0],
      [640, 640],
    ] as const) {
      s.aim(x, z);
      await s.settled();
      s.click(x, z);
      await s.settled();
    }
    if (!waits) s.hold();
    await step(() => s.aim(320, -640));
    await step(() => s.editor.dragStart(0, 0));
    await step(() => {
      s.aim(320, 0);
      s.editor.dragMove(0, 0);
    });
    s.editor.dragEnd(0, 0, 0);
    s.release();
    await s.settled();
    laid.push(poses(s.editor));
  }

  const [waited, quick] = laid;
  expect(waited).toEqual([
    [0, -640, 0],
    [0, 0, 0],
    [640, 0, 0],
    [640, 640, 0],
  ]);
  expect(quick).toEqual(waited);
}, 120_000);

it("opens a new world with nothing held after a delayed turn and click", async () => {
  const s = await prepared();
  s.hold();
  s.editor.rotate(0);
  s.click(0, 0);
  const opening = s.editor.newWorld("Second");
  await new Promise((resolve) => setTimeout(resolve, 50));
  s.release();
  expect(await opening).toBe(true);
  await s.settled();
  expect(poses(s.editor)).toEqual([]);
  expect(s.editor.snapshot()).toMatchObject({
    mode: "select",
    activeItem: null,
    pendingItem: null,
  });
}, 120_000);

it.each([false, true])(
  "places a model dragged from the library when nothing was held (delayed: %s)",
  async (delayed) => {
    const s = await prepared();
    s.editor.chooseItem(null);
    await s.settled();
    const drag = new PaletteDrag(s.editor);
    if (delayed) s.hold();
    drag.start(s.item);
    s.aim(320, 0);
    drag.drop(0, 0, 0);
    drag.end();
    s.release();
    await s.settled();
    expect(poses(s.editor).map(([x]) => x)).toEqual([320]);
    expect(s.editor.snapshot().activeItem).toBeNull();
  },
  120_000,
);

async function pastedBefore(
  action: "cancel" | "select-tool" | "measure" | "undo" | "redo",
  slow: boolean,
) {
  const s = await prepared();
  const answered = async (): Promise<void> => (slow ? undefined : s.settled());
  s.editor.redo(0);
  await s.settled();
  await placeAt(s.editor, s.backend, s.item, 640, 0);
  await s.settled();
  s.editor.chooseItem(null);
  s.editor.selectAll();
  s.editor.copySelection();
  await s.settled();
  s.editor.undo(0);
  await s.settled();
  s.editor.selectAll();
  await s.settled();
  const before = poses(s.editor).length;
  if (slow) s.hold();
  s.editor.moveSelectionBy(1, 0, 0);
  await answered();
  s.editor.pasteClipboard();
  await answered();
  s.click(320, 0);
  await answered();
  s.input.run(action, 0);
  s.release();
  await s.settled();
  return { before, left: outcome(s) };
}

it.each(["cancel", "select-tool", "measure", "undo", "redo"] as const)(
  "keeps a paste clicked down just before %s when the layout worker is slow, as when I wait for each",
  async (action) => {
    const waited = await pastedBefore(action, false);
    const quick = await pastedBefore(action, true);

    expect(quick).toEqual(waited);
    expect(quick.left.poses.length - quick.before).toBe(action === "undo" ? 0 : 2);
  },
  120_000,
);

it("undoes the previous edit after a waiting selection click", async () => {
  const s = await prepared();
  s.editor.redo(0);
  await s.settled();
  s.editor.selectAll();
  await s.settled();
  s.editor.chooseItem(null);
  s.editor.selectAll();
  await s.settled();
  s.hold();
  s.editor.moveSelectionBy(1, 0, 0);
  s.click(640, 640);
  s.input.run("undo", 0);
  s.release();
  await s.settled();
  expect(poses(s.editor)).toEqual([[-640, 0, 0]]);
}, 120_000);

it("pastes at the nearest spot that fits also when the pointer moves on before the layout worker answers", async () => {
  const landed: unknown[] = [];
  for (const waits of [true, false]) {
    const s = await start();
    const plain = await importUsersBricks(s.editor, "my-plain-brick.ldr", brick);
    const short = await importUsersBricks(s.editor, "my-short-brick.ldr", [
      "1 1 20 0 0 1 0 0 0 1 0 0 0 1 3010.dat",
    ]);
    for (const [item, x, z] of [
      [short, 0, 120],
      [plain, -20, 60],
      [short, 0, -20],
    ] as const) {
      await chosen(s.editor, item);
      await s.settled();
      if (item === short) s.editor.rotate(0);
      s.click(x, z);
      await s.settled();
    }
    s.editor.chooseItem(null);
    s.editor.selectAll();
    s.editor.copySelection();
    s.aim(1500, 1500);
    s.editor.pasteClipboard();
    await s.settled();
    s.hold();
    s.click(0, 140);
    if (waits) {
      s.release();
      await s.settled();
    }
    s.aim(220, 0);
    s.release();
    await s.settled();
    landed.push(poses(s.editor));
  }

  const [waited, quick] = landed;
  expect(waited).toHaveLength(6);
  expect(quick).toEqual(waited);
}, 120_000);

it.each([
  [
    "the next piece I click in the preview of a line I just drew",
    [
      [0, 640, 200, 640],
      [640, 640, 640, 640],
    ],
    2,
  ],
  [
    "track drawn from beside a join I just made",
    [
      [320, 0, 640, 160],
      [640, 0, 640, 0],
      [640, 0, 960, 160],
    ],
    3,
  ],
] as const)(
  "lays %s also when the layout worker hasn't answered yet",
  async (_what, strokes, pieces) => {
    const laid: unknown[] = [];
    for (const waits of [true, false]) {
      const s = await start();
      await chosen(s.editor, "track:ldraw:74746");
      await s.settled();
      if (!waits) s.hold();
      for (const [x, z, toX, toZ] of strokes) {
        s.aim(x, z);
        if (waits) await s.settled();
        s.editor.dragStart(0, 0);
        if (waits) await s.settled();
        s.aim(toX, toZ);
        if (x !== toX || z !== toZ) s.editor.dragMove(0, 0);
        s.editor.dragEnd(0, 0, 0);
        if (waits) await s.settled();
      }
      s.release();
      await s.settled();
      laid.push(s.editor.dump().laidTrack);
    }

    const [waited, quick] = laid;
    expect(waited).toHaveLength(pieces);
    expect(quick).toEqual(waited);
  },
  120_000,
);
