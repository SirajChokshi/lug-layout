import { afterEach, expect, it, vi } from "vitest";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";

type Ground = readonly [number, number];

const HUT = "my-hut.ldr";
const HUT_PARTS = [
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 15 0 -56 0 1 0 0 0 1 0 0 0 1 3022.dat",
];
const SHED = "my-shed.ldr";
const SHED_PARTS = ["1 2 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const HUT_AT: Ground = [0, 0];
const SHED_AT: Ground = [0, 400];
const SECOND_HUT_AT: Ground = [400, 400];
const ALONG_32_STUDS: readonly [Ground, Ground] = [
  [-320, -200],
  [320, -200],
];
const ALONG_10_STUDS: readonly [Ground, Ground] = [
  [-320, -400],
  [-120, -400],
];
const TEST_TIMEOUT_MS = 240_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function builderWithAHutAndAShed() {
  const { editor, backend, outcomes } = await startAimedEditor();
  const hut = await importUsersBricks(editor, HUT, HUT_PARTS);
  await placeAt(editor, backend, hut, ...HUT_AT);
  editor.chooseItem(null);
  const shed = await importUsersBricks(editor, SHED, SHED_PARTS);
  await placeAt(editor, backend, shed, ...SHED_AT);
  editor.chooseItem(null);
  const layRuler = ([from, to]: readonly [Ground, Ground]): void => {
    backend.aim(...from);
    editor.dragStart(0, 0);
    backend.aim(...to);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  const seen = () => {
    const { placements, labels, history, rulers } = editor.snapshot();
    return {
      models: placements,
      rulers: labels.filter((label) => label.kind === "ruler").map((label) => label.text),
      counted: rulers,
      said: outcomes.latest()?.text.headline,
      undoes: history.undoTitle,
      redoes: history.redoTitle,
    };
  };
  return { editor, backend, hut, layRuler, seen };
}

it(
  "takes back a ruler just laid in Measure, not the model a builder placed before it: undo lifts the ruler, redo lays it again, and the next undo takes the last model",
  async () => {
    const { editor, layRuler, seen } = await builderWithAHutAndAShed();
    editor.setMeasuring(true);
    layRuler(ALONG_32_STUDS);
    const laid = seen();
    editor.undo(0);
    const undone = seen();
    editor.redo(0);
    const redone = seen();
    editor.undo(0);
    editor.undo(0);
    const undoneTwice = seen();

    expect({ laid, undone, redone, undoneTwice }).toEqual({
      laid: {
        models: 2,
        rulers: ["32 studs · 25.6 cm"],
        counted: 1,
        said: "Laid a ruler",
        undoes: "lay a ruler",
        redoes: null,
      },
      undone: {
        models: 2,
        rulers: [],
        counted: 0,
        said: "Undid lay a ruler",
        undoes: `place ${SHED}`,
        redoes: "lay a ruler",
      },
      redone: {
        models: 2,
        rulers: ["32 studs · 25.6 cm"],
        counted: 1,
        said: "Redid lay a ruler",
        undoes: "lay a ruler",
        redoes: null,
      },
      undoneTwice: {
        models: 1,
        rulers: [],
        counted: 0,
        said: `Undid place ${SHED}`,
        undoes: `place ${HUT}`,
        redoes: `place ${SHED}`,
      },
    });
  },
  TEST_TIMEOUT_MS,
);

it(
  "undoes rulers and models in the order a builder made them, in whichever tool is active, and brings back rulers removed with Delete or cleared",
  async () => {
    const { editor, backend, hut, layRuler, seen } = await builderWithAHutAndAShed();
    editor.setMeasuring(true);
    layRuler(ALONG_32_STUDS);
    await placeAt(editor, backend, hut, ...SECOND_HUT_AT);
    editor.chooseItem(null);
    const placedAfterRuler = seen();
    editor.undo(0);
    const modelUndone = seen();
    editor.undo(0);
    const rulerUndone = seen();
    editor.redo(0);
    editor.setMeasuring(true);
    layRuler(ALONG_10_STUDS);
    editor.deleteSelection(0);
    const deleted = seen();
    editor.undo(0);
    const deleteUndone = seen();
    editor.clearRulers();
    const cleared = seen();
    editor.undo(0);
    const clearUndone = seen();

    expect({
      placedAfterRuler,
      modelUndone,
      rulerUndone,
      deleted,
      deleteUndone,
      cleared,
      clearUndone,
    }).toEqual({
      placedAfterRuler: {
        models: 3,
        rulers: ["32 studs · 25.6 cm"],
        counted: 1,
        said: `Placed ${HUT}`,
        undoes: `place ${HUT}`,
        redoes: null,
      },
      modelUndone: {
        models: 2,
        rulers: ["32 studs · 25.6 cm"],
        counted: 1,
        said: `Undid place ${HUT}`,
        undoes: "lay a ruler",
        redoes: `place ${HUT}`,
      },
      rulerUndone: {
        models: 2,
        rulers: [],
        counted: 0,
        said: "Undid lay a ruler",
        undoes: `place ${SHED}`,
        redoes: "lay a ruler",
      },
      deleted: {
        models: 2,
        rulers: ["32 studs · 25.6 cm"],
        counted: 1,
        said: "Removed a ruler",
        undoes: "remove a ruler",
        redoes: null,
      },
      deleteUndone: {
        models: 2,
        rulers: ["32 studs · 25.6 cm", "10 studs · 8 cm"],
        counted: 2,
        said: "Undid remove a ruler",
        undoes: "lay a ruler",
        redoes: "remove a ruler",
      },
      cleared: {
        models: 2,
        rulers: [],
        counted: 0,
        said: "Removed 2 rulers",
        undoes: "remove 2 rulers",
        redoes: null,
      },
      clearUndone: {
        models: 2,
        rulers: ["32 studs · 25.6 cm", "10 studs · 8 cm"],
        counted: 2,
        said: "Undid remove 2 rulers",
        undoes: "lay a ruler",
        redoes: "remove 2 rulers",
      },
    });
  },
  TEST_TIMEOUT_MS,
);
