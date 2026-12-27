import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";

const BASEPLATE = "ldraw:3811@2";
const OTHER = "ldraw:3811@19";

afterEach(() => {
  vi.restoreAllMocks();
});

it.each(["cancel", "switch", "none"] as const)(
  "completes a confirmed touch placement waiting for the layout worker (then: %s)",
  async (action) => {
    const { editor: opened, backend } = await startAimedEditor();
    if (!(opened instanceof Editor)) throw new Error("the editor is bound to another class");
    const editor = opened;
    try {
      await chosen(editor, OTHER);
      await chosen(editor, BASEPLATE);
      backend.aim(640, 640);
      expect(editor.previewTouchPlacement(0, 0)).toBe(true);

      let held = true;
      const click = editor["clickAt"].bind(editor);
      vi.spyOn(editor as unknown as { clickAt: typeof click }, "clickAt").mockImplementation(
        (...args) => {
          if (held) throw LAYOUT_PENDING;
          click(...args);
        },
      );
      editor.confirmTouchPlacement(0);
      expect(editor.touchPlacementPending()).toBe(true);
      expect(editor.snapshot().placements).toBe(0);

      switch (action) {
        case "cancel":
          editor.cancelGesture();
          editor.chooseItem(null);
          editor.clearTouchPlacement();
          break;
        case "switch":
          editor.chooseItem(OTHER);
          break;
        case "none":
          break;
        default: {
          const unhandled: never = action;
          throw new Error(`unhandled action ${String(unhandled)}`);
        }
      }

      backend.aim(2560, 1920);
      held = false;
      editor["layoutAnswered"]();
      await vi.waitFor(() => expect(editor.queuedEditsWaiting()).toBe(false), { timeout: 30_000 });
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
      expect(editor.queuedEditsWaiting()).toBe(false);
      expect(editor.snapshot().placements).toBe(1);
      expect({ mode: editor.snapshot().mode, active: editor.snapshot().activeItem }).toEqual(
        {
          cancel: { mode: "select", active: null },
          switch: { mode: "place", active: OTHER },
          none: { mode: "place", active: BASEPLATE },
        }[action],
      );
      const { refs, placements } = editor.dump();
      expect(
        placements.refId.map((ref, i) => `${refs[ref]} ${placements.x[i]},${placements.z[i]}`),
      ).toEqual([`${BASEPLATE} 640,640`]);
    } finally {
      editor.dispose();
    }
  },
  120_000,
);
