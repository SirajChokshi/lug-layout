import { STUD_LDU } from "@brr/math";
import type { ISceneBackend } from "@brr/render";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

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
  return { editor, backend, outcomes, first, second };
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

it("removes a deleted object from the scene when its earlier drawing was waiting for the layout worker", async () => {
  const { editor, backend, first } = await twoModels();
  const farModels = new Map<number, unknown>();
  vi.spyOn(backend as ISceneBackend, "setFarModel").mockImplementation((id, placement) => {
    if (placement) farModels.set(id, placement);
    else farModels.delete(id);
  });
  const placed = editor["placed"];
  for (const model of placed.models()) placed.useFarModel(model.placeable, 1);
  expect(farModels.size).toBe(2);

  editor.deleteSelection(0);
  expect(farModels.size).toBe(1);

  const finished = interrupt(editor, "drawing");
  try {
    perform(() => editor.undo(0));
  } finally {
    finished();
  }
  expect(editor.layoutObjects().filter((object) => object.kind === "model")).toHaveLength(2);

  const restored = editor.layoutObjects().find((object) => object.id === first.id);
  if (!restored) throw new Error("undo didn't restore the model");
  expect(editor.selectLayoutObject(restored.id)).toBeNull();
  editor.deleteSelection(0);
  editor["layoutAnswered"]();

  expect(editor.layoutObjects().filter((object) => object.kind === "model")).toHaveLength(1);
  expect([...farModels.keys()]).toEqual(placed.models().map((model) => model.id));
}, 120_000);

async function trackLine(trains: number) {
  const { editor, backend, outcomes } = await startAimedEditor();
  disposals.push(() => editor.dispose());
  if (!(editor instanceof Editor)) throw new Error("the editor is bound to another class");
  const chunks = new Map<number, number>();
  vi.spyOn(backend as ISceneBackend, "setChunk").mockImplementation((key, chunk) => {
    chunks.set(key, chunk.count);
  });
  vi.spyOn(backend as ISceneBackend, "deleteChunk").mockImplementation((key) => {
    chunks.delete(key);
  });
  await chosen(editor, trackToolId("ldraw:74746"));
  backend.aim(-24 * STUD_LDU, 0);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  backend.aim(24 * STUD_LDU, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  if (trains > 1) {
    for (let i = 0; i < 8; i++) editor.extendTrack("straight", 0);
  }
  editor.dropTrackEnd();
  await chosen(editor, null);
  for (let i = 0; i < trains; i++) {
    await placeAt(editor, backend, "omr:10133-1", (i === 0 ? 0 : 65) * STUD_LDU, 0);
  }
  await chosen(editor, null);
  editor["layoutAnswered"]();
  const drawn = () => [...chunks.values()].reduce((sum, count) => sum + count, 0);
  return { editor, outcomes, drawn };
}

it("redraws and synchronizes track when undoing and redoing wait for the layout worker", async () => {
  const { editor, outcomes, drawn } = await trackLine(0);
  const laid = drawn();
  expect(laid).toBeGreaterThan(0);
  const pieces = editor["trackWorld"].drawing()?.pieceCount ?? 0;

  const link = editor["layoutLink"] as unknown as {
    post(endpoint: unknown, request: { kind: string; members?: ReadonlyArray<unknown> }): void;
  };
  let sent: number | null = null;
  const post = link.post.bind(link);
  vi.spyOn(link, "post").mockImplementation((endpoint, request) => {
    post(endpoint, request);
    if (request.kind === "laid") sent = request.members?.length ?? null;
  });
  const layout = editor["layoutLink"];
  const original = layout.syncLaid.bind(layout);
  let waiting = false;
  let interrupted = false;
  vi.spyOn(layout, "syncLaid").mockImplementation((members, changed) => {
    if (waiting) {
      interrupted = true;
      throw LAYOUT_PENDING;
    }
    original(members, changed);
  });

  for (const step of ["undo", "redo"] as const) {
    const before = outcomes.latest()?.serial ?? 0;
    waiting = true;
    interrupted = false;
    try {
      perform(() => editor[step](0));
    } finally {
      waiting = false;
    }
    expect(interrupted).toBe(true);
    expect(editor["trackWorld"].drawing()?.pieceCount).toBe(step === "undo" ? 0 : pieces);
    editor["layoutAnswered"]();
    expect(drawn()).toBe(step === "undo" ? 0 : laid);
    expect(sent).toBe(step === "undo" ? 0 : pieces);
    expect(outcomes.latest()?.serial).toBe(before + 1);
  }
}, 120_000);

it.each(["members", "standing"] as const)(
  "restores every train after restoring train %s waits for the layout worker",
  async (point) => {
    const { editor, outcomes } = await trackLine(2);
    const trains = () => editor.snapshot().trains.map((train) => train.onRails);
    expect(trains()).toEqual([true, true]);
    editor.selectAll();
    editor.deleteSelection(0);
    expect(trains()).toEqual([]);

    let interrupted = false;
    const fail = (): never => {
      interrupted = true;
      throw LAYOUT_PENDING;
    };
    const spy =
      point === "members"
        ? vi
            .spyOn(editor as unknown as { trainMembers(pose: never): unknown }, "trainMembers")
            .mockImplementationOnce(fail)
        : vi
            .spyOn(
              editor["railYard"] as unknown as { stoodAgain(parked: never): unknown },
              "stoodAgain",
            )
            .mockImplementationOnce(fail);
    const before = outcomes.latest()?.serial ?? 0;
    try {
      perform(() => editor.undo(0));
    } finally {
      spy.mockRestore();
    }
    expect(interrupted).toBe(true);
    editor["layoutAnswered"]();
    expect(trains()).toEqual([true, true]);
    expect(outcomes.latest()?.serial).toBe(before + 1);

    editor.redo(0);
    editor["layoutAnswered"]();
    expect(trains()).toEqual([]);
  },
  120_000,
);
