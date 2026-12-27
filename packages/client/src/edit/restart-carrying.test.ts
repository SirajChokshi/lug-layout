import { afterEach, expect, it, vi } from "vitest";
import { editorOn, settle, type Wire } from "../layout/layout-worker-boundary.test-support.ts";
import { importUsersBricks, placeAt } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(["before editing", "during editing"] as const)(
  "moves, turns and undoes a custom building with its baseplate when the layout worker restarts %s",
  async (when) => {
    const wires: Wire[] = [];
    const { editor, backend } = await editorOn(wires, true);
    try {
      const idle = async (): Promise<void> => {
        for (let k = 0; k < 8; k++) {
          await settle(wires);
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      const pumped = async <T>(promise: Promise<T>): Promise<T> => {
        const done = { value: false };
        const end = (): void => {
          done.value = true;
        };
        promise.then(end, end);
        while (!done.value) {
          await settle(wires);
          await new Promise((resolve) => setTimeout(resolve, 2));
        }
        return promise;
      };
      const base = await pumped(
        importUsersBricks(editor, "my-lawn.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
      );
      const hut = await pumped(
        importUsersBricks(editor, "my-hut.ldr", [
          "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
          "1 14 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
        ]),
      );
      for (const [item, x] of [
        [base, 0],
        [hut, 100],
      ] as const) {
        await pumped(chosen(editor, item));
        await pumped(placeAt(editor, backend, item, x, 0));
        await idle();
      }
      editor.chooseItem(null);
      const [lawn] = editor.placedCopies(new Set([base]));
      if (!lawn) throw new Error("the baseplate isn't in the world");
      editor.selectPlacements([lawn.key]);
      await idle();

      const state = () => {
        const models = editor["placed"].models();
        return [base, hut].map((item) => {
          const model = models.find((placed) => placed.placeable.id === item);
          if (!model) throw new Error("an imported model isn't in the world");
          return { x: model.handle.x, z: model.handle.z, rot: model.handle.rot };
        });
      };
      const initial = [
        { x: 0, z: 0, rot: 0 },
        { x: 100, z: 0, rot: 0 },
      ];
      expect(state()).toEqual(initial);

      const restart = (): void => {
        const worker = wires[wires.length - 1];
        if (!worker) throw new Error("no layout worker");
        const count = wires.length;
        worker.fail("the layout worker stopped answering");
        expect(wires.length).toBe(count + 1);
      };

      let expected: Array<typeof initial>;
      if (when === "before editing") {
        restart();
        await idle();
        editor.rotate(0);
        await idle();
        editor.moveSelectionBy(20, 0, 0);
        await idle();
        expected = [
          initial,
          [
            { x: 0, z: 0, rot: 1 },
            { x: 0, z: -100, rot: 1 },
          ],
          [
            { x: 20, z: 0, rot: 1 },
            { x: 20, z: -100, rot: 1 },
          ],
        ];
      } else {
        const worker = wires[wires.length - 1];
        if (!worker) throw new Error("no layout worker");
        worker.holdMain = true;
        editor.moveSelectionBy(20, 0, 0);
        editor.rotate(0);
        editor.moveSelectionBy(20, 0, 0);
        restart();
        for (const one of wires) one.holdMain = false;
        await idle();
        expected = [
          initial,
          [
            { x: 20, z: 0, rot: 0 },
            { x: 120, z: 0, rot: 0 },
          ],
          [
            { x: 20, z: 0, rot: 1 },
            { x: 20, z: -100, rot: 1 },
          ],
          [
            { x: 40, z: 0, rot: 1 },
            { x: 40, z: -100, rot: 1 },
          ],
        ];
      }
      expect(state()).toEqual(expected[expected.length - 1]);

      for (let k = expected.length - 2; k >= 0; k--) {
        editor.undo(0);
        await idle();
        expect(state()).toEqual(expected[k]);
      }
      expect(editor.layoutWaiting()).toBe(false);
      expect(editor.snapshot().status).toBe("ready");
    } finally {
      editor.dispose();
    }
  },
  60000,
);
