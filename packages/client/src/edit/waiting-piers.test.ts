import { PLATE_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { LAYER_SERVICE, PLACEABLE_CATALOG, TRACK_PIERS } from "../tokens.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHT = "74746";
const RAISED_PLATES = 9;

afterEach(() => {
  vi.unstubAllGlobals();
});

it(
  "drops a raised stroke still waiting for its piers when an Undo and a new edit change the world first",
  async () => {
    const { container, editor, backend } = await startAimedEditor();
    const layers = container.get(LAYER_SERVICE);
    const parts = container.get(PLACEABLE_CATALOG).parts();
    const placingPiers = (): boolean => editor.snapshot().track?.placingPiers ?? false;
    layers.create("Scenery", "parts");
    await chosen(editor, `track:ldraw:${STRAIGHT}`);
    editor.raiseTrack(RAISED_PLATES);
    backend.aim(-640, 0);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(0, 0);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
    const waited = placingPiers();
    editor.undo(0);
    layers.create("Trees", "parts");
    await vi.waitFor(() => expect(placingPiers()).toBe(false), { timeout: 60_000 });
    const laid = editor.dump().laidTrack.length;
    const { undo, undoDepth } = editor.snapshot().history;
    await container.get(TRACK_PIERS).piersFor({
      pieces: [
        {
          indices: [],
          bottomLdu: RAISED_PLATES * PLATE_LDU,
          antiStuds: new Int32Array(0),
          heldAntiStuds: new Int32Array(0),
          restPoints: new Float64Array(2),
          trackColor: parts.find((part) => part.id === STRAIGHT)?.producedColor ?? null,
          centreX: 0,
          centreZ: 0,
        },
      ],
      fits: () => true,
    });
    editor.dispose();

    expect({ waited, laid, undo, undoDepth }).toEqual({
      waited: true,
      laid: 0,
      undo: "layer",
      undoDepth: 1,
    });
  },
  TIMEOUT_MS,
);
