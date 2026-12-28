import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { LAYOUT_PENDING } from "./layout-link.ts";
import { editorOn, holdingYard, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const TURN_FRAMES = 100;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["frame", "worker answer"] as const)(
  "keeps a deferred hover until the layout worker answers, when first shown by the %s",
  async (trigger) => {
    const wires: Wire[] = [];
    const { editor, backend } = await holdingYard(wires);
    const turnOwed = () => editor.snapshot().hover?.placement?.turnSettled === false;
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    await settle(wires);
    for (let frame = 0; frame < TURN_FRAMES && turnOwed(); frame++) {
      editor["assistFrame"](performance.now());
      await settle(wires);
    }
    const expected = editor.snapshot().hover;
    expect(turnOwed()).toBe(false);
    expect(expected).not.toBeNull();
    editor["update"]({ hover: null });
    editor["owedHoverSnap"] = editor.snapshot().snap;
    editor["owedHoverFrames"] = 0;
    editor["hoverOwed"] = true;
    const hover = vi.spyOn(editor as unknown as { hoverView(): unknown }, "hoverView");
    hover.mockImplementation(() => {
      throw LAYOUT_PENDING;
    });

    expect(() => {
      if (trigger === "frame") {
        editor["showOwedHover"]();
        editor["showOwedHover"]();
      } else {
        editor["layoutAnswered"]();
      }
    }).not.toThrow();
    expect(editor.snapshot().hover).toBeNull();
    expect(editor["hoverOwed"]).toBe(true);

    hover.mockRestore();
    editor["showOwedHover"]();
    editor["showOwedHover"]();
    expect(editor.snapshot().hover).toEqual(expected);
    expect(editor["hoverOwed"]).toBe(false);
  },
  120_000,
);

it("still reports an unexpected error while showing a deferred hover", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await holdingYard(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor["owedHoverFrames"] = 0;
  editor["hoverOwed"] = true;
  const failure = new Error("unexpected hover failure");
  vi.spyOn(editor as unknown as { hoverView(): unknown }, "hoverView").mockImplementation(() => {
    throw failure;
  });
  editor["showOwedHover"]();
  expect(() => editor["showOwedHover"]()).toThrow(failure);
}, 120_000);

it("retries a published road hover with the road readout of that publication", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  const choosing = chosen(editor, "ldraw:44336p04@72");
  const picked = { done: false };
  void choosing.then(() => {
    picked.done = true;
  });
  while (!picked.done) await settle(wires);
  await choosing;

  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  const older = editor.snapshot().snap;
  expect(older).not.toBeNull();

  editor["update"]({ hover: null });
  editor["owedHoverSnap"] = null;
  editor["owedHoverFrames"] = 0;
  editor["hoverOwed"] = true;
  const hover = vi.spyOn(editor as unknown as { hoverView(): unknown }, "hoverView");
  hover.mockImplementationOnce(() => {
    throw LAYOUT_PENDING;
  });
  expect(() => editor["showAssist"]("published")).toThrow(LAYOUT_PENDING);
  editor["layoutWaits"] = true;
  expect(editor.snapshot().hover).toBeNull();
  expect(editor["hoverOwed"]).toBe(true);

  hover.mockRestore();
  editor["layoutAnswered"]();
  expect(editor.snapshot().hover).not.toBeNull();
  expect(editor.snapshot().snap).toEqual(older);
  expect(editor["hoverOwed"]).toBe(false);
}, 30_000);
