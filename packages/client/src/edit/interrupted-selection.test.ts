import { STUD_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";

const disposals: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function twoModels() {
  const { editor, backend, outcomes } = await startAimedEditor();
  disposals.push(() => editor.dispose());
  if (!(editor instanceof Editor)) throw new Error("the editor is bound to another class");
  const model = await importUsersBricks(editor, "my-signal-tower.ldr", [
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 2 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
  ]);
  await placeAt(editor, backend, model, -320, 320);
  await placeAt(editor, backend, model, 320, 320);
  await chosen(editor, null);
  const [first, second] = editor.layoutObjects().filter((object) => object.kind === "model");
  if (!first || !second) throw new Error("the two models weren't placed");
  expect(editor.selectLayoutObject(first.id)).toBeNull();
  return { editor, outcomes, first, second };
}

type Interruption = "drawing" | "plan" | "selection";

function interrupt(editor: Editor, point: Interruption): () => void {
  let interrupted = false;
  const fail = (): never => {
    interrupted = true;
    throw LAYOUT_PENDING;
  };
  let spy: { mockRestore(): void };
  switch (point) {
    case "drawing": {
      const placed = editor["placed"] as unknown as { rebuild(keys: Iterable<number>): unknown };
      spy = vi.spyOn(placed, "rebuild").mockImplementationOnce(fail);
      break;
    }
    case "plan":
      spy = vi.spyOn(editor["facts"], "flush").mockImplementationOnce(fail);
      break;
    case "selection": {
      const show = editor["show"].bind(editor);
      const wrapper = vi.spyOn(editor as unknown as { show: typeof show }, "show");
      wrapper.mockImplementation((...args) => {
        try {
          return show(...args);
        } finally {
          wrapper.mockRestore();
          vi.spyOn(
            editor as unknown as { selectableWhole(chosen: never): unknown },
            "selectableWhole",
          ).mockImplementationOnce(fail);
        }
      });
      spy = wrapper;
      break;
    }
    default: {
      const unhandled: never = point;
      throw new Error(`unhandled interruption ${String(unhandled)}`);
    }
  }
  return () => {
    spy.mockRestore();
    expect(interrupted).toBe(true);
  };
}

function perform(action: () => void): void {
  try {
    action();
  } catch (error) {
    if (error !== LAYOUT_PENDING) throw error;
  }
}

it.each<Interruption>(["drawing", "plan", "selection"])(
  "keeps edited models selected and reports each edit when %s waits for the layout worker",
  async (point) => {
    const { editor, outcomes, first, second } = await twoModels();
    const selected = () =>
      editor
        .layoutObjects()
        .filter((object) => object.selected)
        .map((object) => object.id);
    const location = (id: string) =>
      editor.layoutObjects().find((object) => object.id === id)?.location;

    const steps: Array<{ action: () => void; selection: string[]; headline: RegExp }> = [
      {
        action: () => editor.labelSelection({ name: "First model" }, 0),
        selection: [first.id],
        headline: /name/i,
      },
      {
        action: () => editor.moveSelectionBy(STUD_LDU, 0, 0),
        selection: [first.id],
        headline: /moved/i,
      },
      {
        action: () => editor.deleteSelection(0),
        selection: [],
        headline: /delet|remov/i,
      },
      { action: () => editor.undo(0), selection: [first.id], headline: /undid|undo/i },
      { action: () => editor.undo(0), selection: [first.id], headline: /undid|undo/i },
      { action: () => editor.undo(0), selection: [first.id], headline: /undid|undo/i },
    ];

    for (const step of steps) {
      const before = outcomes.latest()?.serial ?? 0;
      const finished = interrupt(editor, point);
      try {
        perform(step.action);
      } finally {
        finished();
      }
      editor["layoutAnswered"]();
      expect(selected()).toEqual(step.selection);
      expect(editor.snapshot().selection === null).toBe(step.selection.length === 0);
      const outcome = outcomes.latest();
      expect(outcome?.serial).toBe(before + 1);
      expect(outcome?.text.headline).toMatch(step.headline);
    }
    expect(location(first.id)).toBe(first.location);
    expect(location(second.id)).toBe(second.location);
    expect(editor.layoutObjects().find((object) => object.id === first.id)?.name).toBe(first.name);
  },
  120_000,
);

it("keeps a later choice of object when an interrupted edit finishes showing its selection", async () => {
  const { editor, first, second } = await twoModels();
  const finished = interrupt(editor, "selection");
  try {
    perform(() => editor.moveSelectionBy(STUD_LDU, 0, 0));
  } finally {
    finished();
  }
  expect(editor.selectLayoutObject(second.id)).toBeNull();
  editor.labelSelection({ name: "Second model" }, 0);
  editor["layoutAnswered"]();

  expect(
    editor
      .layoutObjects()
      .filter((object) => object.selected)
      .map(({ id, name }) => ({ id, name })),
  ).toEqual([{ id: second.id, name: "Second model" }]);
  expect(editor.layoutObjects().find((object) => object.id === first.id)?.location).not.toBe(
    first.location,
  );
  expect(editor.snapshot().selection?.primary.label).toContain("Second model");
}, 120_000);
