import type { ISceneBackend } from "@brr/render";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const CABOOSE = "omr:10014-1";
const LOW_TUNNEL = [
  ...[-120, 120].flatMap((z) =>
    [-24, -48, -72].map((y) => `1 4 0 ${y} ${z} 1 0 0 0 1 0 0 0 1 3001.dat`),
  ),
  "1 72 0 -80 0 1 0 0 0 1 0 0 0 1 3027.dat",
];

afterEach(() => {
  vi.unstubAllGlobals();
});

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

it(
  "moves a dragged train along with the mouse past a model and says it would run into it",
  async () => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    await chosen(editor, STRAIGHTS);
    backend.aim(-960, 0);
    editor.pointerMove(0, 0);
    await answered(editor);
    editor.dragStart(0, 0);
    backend.aim(320, 0);
    editor.dragMove(0, 0);
    await answered(editor);
    editor.dragEnd(0, 0, 0);
    await answered(editor);
    const tunnel = await importUsersBricks(editor, "my-low-tunnel.ldr", LOW_TUNNEL);
    await placeAt(editor, backend, tunnel, 0, 0);
    await answered(editor);
    await placeAt(editor, backend, CABOOSE, -640, 0);
    await answered(editor);
    editor.chooseItem(null);
    editor.click(0, 0, 0);
    editor.selectDragStart(0, 0, false);
    const scene: ISceneBackend = backend;
    const ghosts = vi.spyOn(scene, "placeGhost");
    const dragged = [];
    for (const x of [-560, -80, 80]) {
      backend.aim(x, 0);
      editor.pointerMove(0, 0);
      editor.selectDragMove(0, 0);
      const ghost = ghosts.mock.lastCall?.[0];
      await answered(editor);
      const { gesture } = editor.snapshot();
      dragged.push({ x, ghost, refusal: gesture?.kind === "train" ? gesture.refusal : undefined });
    }
    editor.dispose();

    const refusal = "10014-1 Caboose would run into my-low-tunnel.ldr";
    expect(dragged).toEqual([
      { x: -560, ghost: -560, refusal: null },
      { x: -80, ghost: -80, refusal },
      { x: 80, ghost: 80, refusal },
    ]);
  },
  TIMEOUT_MS,
);
