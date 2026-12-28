import { expect, it, vi } from "vitest";
import { importUsersBricks, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { PALETTE_DRAG } from "../tokens.ts";

it.each([false, true])(
  "places a library item that loads after its drop where it was dropped (view moves: %s)",
  async (moves) => {
    const { container, editor, backend } = await startAimedEditor();
    try {
      const brick = await importUsersBricks(editor, "my-dropped-brick.ldr", [
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      ]);
      editor.chooseItem(null);
      const drag = container.get(PALETTE_DRAG);
      const loading = Promise.withResolvers<boolean>();
      backend.aim(40, 60);
      drag.startPick(() => loading.promise);
      drag.drop(0, 0, 0);
      drag.end();
      expect(editor.snapshot().placements).toBe(0);
      if (moves) backend.aim(400, 300);
      editor.chooseItem(brick);
      loading.resolve(true);
      await vi.waitFor(() => expect(editor.snapshot().placements).toBe(1));
      const { x, z } = editor.dump().placements;
      expect([Array.from(x), Array.from(z)]).toEqual([[40], [60]]);
      editor.undo(0);
      await vi.waitFor(() => expect(editor.snapshot().placements).toBe(0));
    } finally {
      editor.dispose();
      vi.unstubAllGlobals();
    }
  },
  120_000,
);
