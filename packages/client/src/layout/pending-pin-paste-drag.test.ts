import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ORIGINAL = [
  [0, 0],
  [2000, 1200],
];
const LANDED = [...ORIGINAL, [640, 0]];
const MOVED = [...ORIGINAL, [640, 1000]];

const CASES = [
  ["drag", MOVED],
  ["escape", LANDED],
  ["other model", LANDED],
  ["refused move", LANDED],
  ["undo", LANDED],
  ["tool", MOVED],
  ["world", []],
] as const;

type Action = (typeof CASES)[number][0];

async function dragWhilePinsWait(action: Action) {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires, true);
  const pumped = async <T>(promise: Promise<T>): Promise<T> => {
    const state = { done: false };
    const finish = () => {
      state.done = true;
    };
    void promise.then(finish, finish);
    while (!state.done) await settle(wires);
    return promise;
  };
  const flush = async () => {
    for (let k = 0; k < 3; k++) {
      await settle(wires);
      editor["frameWork"](performance.now());
    }
    await settle(wires);
  };
  const text = [
    "0 My module with Technic holes",
    "0 Name: my-pin-module.ldr",
    "0 Author: Brick Railroad tests",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    ...[-310, 310].map((x) => `1 0 ${x} -24 0 0 0 1 0 1 0 -1 0 0 3701.dat`),
    "",
  ].join("\n");
  expect(
    await pumped(
      editor.importModelFile({
        name: "my-pin-module.ldr",
        bytes: new TextEncoder().encode(text),
      }),
    ),
  ).toBe(true);
  for (let k = 0; k < 100 && editor.snapshot().studChecks > 0; k++) await settle(wires);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("my-pin-module.ldr didn't import");

  const place = async (x: number, z: number) => {
    await pumped(chosen(editor, item));
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await flush();
    editor.click(0, 0, 0);
    await flush();
    editor.chooseItem(null);
    await flush();
  };
  await place(0, 0);
  backend.aim(0, 0);
  editor.click(0, 0, 0);
  await flush();
  editor.copySelection();
  await flush();
  await place(2000, 1200);

  backend.aim(680, 0);
  editor.pasteClipboard();
  editor.pointerMove(0, 0);
  await vi.waitFor(
    async () => {
      await flush();
      const gesture = editor.snapshot().gesture;
      const bridges = gesture?.kind === "paste" ? gesture.placement?.bridges : undefined;
      expect(bridges?.some((bridge) => bridge.pin !== null && !bridge.waiting)).toBe(true);
    },
    { timeout: 30_000 },
  );

  const dropPins = editor["dropPins"].bind(editor);
  const waiting = vi
    .spyOn(editor as unknown as { dropPins: typeof dropPins }, "dropPins")
    .mockImplementation((...args) => ({ ...dropPins(...args), waiting: true }));
  editor.click(0, 0, 0);
  await flush();
  expect(editor["pinDrop"]).not.toBeNull();

  const modules = () => {
    const { refs, placements } = editor.dump();
    return placements.refId.flatMap((ref, i) =>
      refs[ref] === item ? [[placements.x[i] ?? 0, placements.z[i] ?? 0]] : [],
    );
  };
  const during = modules();

  const from = action === "other model" ? [2000, 1200] : [640, 0];
  const to =
    action === "other model"
      ? [2000, 2000]
      : action === "refused move"
        ? [2000, 1200]
        : [640, 1000];
  backend.aim(from[0] ?? 0, from[1] ?? 0);
  editor.pointerMove(0, 0);
  editor.selectDragStart(0, 0, false);
  backend.aim(to[0] ?? 0, to[1] ?? 0);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  if (action === "escape") editor.cancelGesture();
  editor.selectDragEnd(0, 0, 0);
  if (action === "undo") editor.undo(0);
  if (action === "tool") editor.setTableTool(true);
  const opening = action === "world" ? editor.newWorld("Second") : null;

  waiting.mockRestore();
  editor["replayOrRehover"]();
  if (opening !== null) await pumped(opening);
  await flush();
  await flush();
  const after = modules();
  const gesture = editor.snapshot().gesture?.kind ?? null;
  const history: number[][][] = [];
  if (action === "drag") {
    editor.undo(0);
    await flush();
    history.push(modules());
    editor.redo(0);
    await flush();
    history.push(modules());
  }
  return { during, after, gesture, history };
}

it.each(CASES)(
  "lands my own module once after it waited for pins and then handles a drag (%s)",
  async (action, after) => {
    const result = await dragWhilePinsWait(action);
    expect(result).toEqual({
      during: ORIGINAL,
      after,
      gesture: null,
      history: action === "drag" ? [LANDED, MOVED] : [],
    });
  },
  120_000,
);
