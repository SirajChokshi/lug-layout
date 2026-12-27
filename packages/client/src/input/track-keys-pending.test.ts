import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { editorOn, settle, type Wire } from "../layout/layout-worker-boundary.test-support.ts";
import { INPUT_CONTROLLER, WORLD_SESSION } from "../tokens.ts";
import type { KeyFocus } from "./key-focus.ts";

const STRAIGHT = "ldraw:74746";
const CURVE = "ldraw:74747";
const TEXT: KeyFocus = { kind: "text", singleLine: true, inDialog: false, edited: true };
const RAILWAY = [
  "0 My imported railway",
  "0 Name: my-imported-railway.ldr",
  "0 Author: Brick Railroad tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "",
].join("\n");

const disposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(custom = false) {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  disposers.push(() => editor.dispose());
  const input = container.get(INPUT_CONTROLLER);
  const flush = async () => {
    for (let i = 0; i < 6; i++) {
      await settle(wires);
      editor["frameWork"](performance.now());
    }
    await settle(wires);
  };
  const done = async <T>(work: Promise<T>): Promise<T> => {
    const state = { finished: false };
    void work.then(
      () => {
        state.finished = true;
      },
      () => {
        state.finished = true;
      },
    );
    for (let i = 0; !state.finished && i < 200; i++) await flush();
    return work;
  };
  if (custom) {
    const imported = await done(
      editor.importModelFile({
        name: "my-imported-railway.ldr",
        bytes: new TextEncoder().encode(RAILWAY),
      }),
    );
    const item = editor.snapshot().modelImport?.item;
    if (!imported || !item) throw new Error("my-imported-railway.ldr didn't import");
    await done(chosen(editor, item));
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    await flush();
    editor.click(0, 0, 0);
    await flush();
    editor.chooseItem(null);
    await flush();
    await done(chosen(editor, `track:${STRAIGHT}`));
    const east = editor.dump().trackEnds.find((end) => end.xLdu > 300);
    if (!east) throw new Error("the imported railway has no east end");
    backend.aim(east.xLdu, east.zLdu);
    editor.pointerMove(0, 0);
    await flush();
  } else {
    await done(chosen(editor, `track:${STRAIGHT}`));
    backend.aim(-1280, 0);
    editor.pointerMove(0, 0);
    await flush();
    editor.dragStart(0, 0);
    backend.aim(0, 0);
    editor.dragMove(0, 0);
    await flush();
    editor.dragEnd(0, 0, 0);
    await flush();
    backend.aim(-640, 640);
    editor.pointerMove(0, 0);
    await flush();
  }
  const press = (key: string, focus: KeyFocus = { kind: "layout" }, ctrlKey = false) =>
    input.keyDown({
      key,
      ctrlKey,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      composing: false,
      timeStampMs: 0,
      focus,
    });
  const track = () =>
    editor.dump().laidTrack.map((piece) => ({
      ref: piece.ref,
      position: Array.from(piece.position, Number),
      heading: piece.heading,
    }));
  return { editor, container, flush, press, track };
}

const SEQUENCES = [
  { keys: ["w", "w"], added: [STRAIGHT, STRAIGHT], custom: false },
  { keys: ["w", "a", "d"], added: [STRAIGHT, CURVE, CURVE], custom: false },
  { keys: ["w", "d", "a"], added: [STRAIGHT, CURVE, CURVE], custom: false },
  { keys: ["w", "q", ".", "Enter"], added: [STRAIGHT, CURVE], custom: false },
  { keys: ["w", "q", ",", "Enter"], added: [STRAIGHT, CURVE], custom: false },
  { keys: ["w", "a", "d"], added: [STRAIGHT, CURVE, CURVE], custom: true },
  { keys: ["w", "q", ".", "Enter"], added: [STRAIGHT, CURVE], custom: true },
] as const;

it.each(SEQUENCES)(
  "applies quick $keys through the keyboard in the same order as separate presses (imported railway: $custom)",
  async ({ keys, added, custom }) => {
    const quick = await open(custom);
    const before = quick.track().length;
    const mode = quick.editor.snapshot().placementMode;
    for (const key of keys) quick.press(key);
    await quick.flush();

    const slow = await open(custom);
    for (const key of keys) {
      slow.press(key);
      await slow.flush();
    }

    expect(
      quick
        .track()
        .slice(before)
        .map((piece) => piece.ref),
    ).toEqual(added);
    expect(quick.track()).toEqual(slow.track());
    expect(quick.editor.snapshot().placementMode).toBe(mode);
  },
  120_000,
);

it("keeps typing, undo, Escape and tool changes working between quick track keys", async () => {
  const s = await open();
  const before = s.track().length;
  s.press("w");
  const typed = ["a", ".", ",", "w"].map((key) => s.press(key, TEXT));
  s.press("a");
  s.press("z", { kind: "layout" }, true);
  s.press("d");
  s.press("Escape");
  await s.flush();
  const ended = {
    added: s
      .track()
      .slice(before)
      .map((piece) => piece.ref),
    extending: s.editor.snapshot().track?.extend != null,
  };

  s.press("w");
  await s.flush();
  s.press("w");
  s.press("a");
  s.press("u");
  await s.flush();

  expect({ typed, ended, mode: s.editor.snapshot().mode }).toEqual({
    typed: ["native", "native", "native", "native"],
    ended: { added: [STRAIGHT, CURVE], extending: false },
    mode: "measure",
  });
}, 120_000);

it("refuses track keys in a read-only world while the track preview waits", async () => {
  const s = await open();
  const before = s.track().length;
  s.press("w");
  const session = s.container.get(WORLD_SESSION);
  vi.spyOn(session, "view").mockReturnValue({ ...session.view(), readOnly: true });
  (s.editor as unknown as { sessionChanged(): void }).sessionChanged();
  const afterFirst = s.track().length;
  s.press("a");
  s.press(".");
  s.press("d");
  await s.flush();

  expect(s.editor.snapshot().readOnly).toBe(true);
  expect(s.track().length).toBeLessThanOrEqual(Math.max(before + 1, afterFirst));
  expect(
    s
      .track()
      .slice(before)
      .map((piece) => piece.ref),
  ).not.toContain(CURVE);
}, 120_000);

it.each([
  { keys: ["w", "Escape", "a"], custom: false, mode: "track" },
  { keys: ["w", "Escape", "a"], custom: true, mode: "track" },
  { keys: ["w", "a", "u", "a"], custom: false, mode: "measure" },
  { keys: ["w", "a", "Escape", "Escape", "a"], custom: false, mode: "select" },
  { keys: ["w", "a", "z", "a"], custom: false, mode: "zone" },
])(
  "gives A its meaning for the current tool when $keys are pressed quickly (imported railway: $custom)",
  async ({ keys, custom, mode }) => {
    const run = async (separate: boolean) => {
      const s = await open(custom);
      const initial = s.editor.snapshot().placementMode;
      for (const key of keys) {
        s.press(key);
        if (separate) await s.flush();
      }
      await s.flush();
      const state = s.editor.snapshot();
      return {
        track: s.track(),
        mode: state.mode,
        switched: state.placementMode !== initial,
      };
    };
    const quick = await run(false);
    const separate = await run(true);

    expect(quick).toEqual(separate);
    expect({ mode: quick.mode, switched: quick.switched }).toEqual({ mode, switched: true });
  },
  120_000,
);
