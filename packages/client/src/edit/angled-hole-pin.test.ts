import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER, WORLD_SESSION } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";

const TIMEOUT_MS = 120_000;
const QUIET_FRAMES = 12;
const FRAME_MS = 4;
const HOLE_MOUTH_X = 8;
const PIN = ["1 0 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat"];
const angledHole = (x: number): string =>
  `1 4 ${x} -32 0 0.707107 0 0.707107 0 1 0 -0.707107 0 0.707107 3700.dat`;
const uprightHole = (x: number): string => `1 1 ${x} -28 0 1 0 0 0 0 1 0 -1 0 3700.dat`;
const sidewaysHole = (x: number): string => `1 2 ${x} -32 0 0 0 1 0 1 0 -1 0 0 3700.dat`;
const BRICK_WITH_ANGLED_HOLE = ["1 0 0 -8 0 1 0 0 0 1 0 0 0 1 3031.dat", angledHole(0)];
const PIN_IN_HOLE = [[7, -8, 1, 0]];

const disposals: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function holdingPinOver(
  bricks: ReadonlyArray<string> = BRICK_WITH_ANGLED_HOLE,
  x = HOLE_MOUTH_X,
  refuseTurns = false,
) {
  const held: Array<() => void> = [];
  const answers = { holding: false };
  const frames: FrameRequestCallback[] = [];
  const worker = loopbackLayout(layoutKernelOf, () => {
    const [main, far] = messageChannelPorts({ count: 0 });
    return [
      {
        postMessage: (message, transfer) => main.postMessage(message, transfer),
        addEventListener: (type, listener) =>
          main.addEventListener(type, (event) => {
            if (answers.holding) held.push(() => listener(event));
            else listener(event);
          }),
      },
      far,
    ] as const;
  });
  const { editor, backend, container } = await startAimedEditor((bound: Container) => {
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  disposals.push(() => editor.dispose());
  if (refuseTurns) {
    vi.spyOn(container.get(WORLD_SESSION), "addTurnedFrameVariant").mockResolvedValue({
      kind: "refused",
      reason: "no turned copy could be made",
    });
  }
  const settled = async (): Promise<void> => {
    for (let quiet = 0; quiet < QUIET_FRAMES; quiet++) {
      for (const frame of frames.splice(0)) frame(performance.now());
      await new Promise((resolve) => setTimeout(resolve, FRAME_MS));
      const { pendingItem, queuedPlacement } = editor.snapshot();
      if (editor.layoutWaiting() || pendingItem !== null || queuedPlacement !== null) quiet = 0;
    }
  };
  const click = (): void => {
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
  };
  const brick = await importUsersBricks(editor, "my-angled-hole.ldr", bricks);
  const pin = await importUsersBricks(editor, "my-pin.ldr", PIN);
  const pins = () => {
    const { refs, placements } = editor.dump();
    return placements.refId.flatMap((ref, i) =>
      refs[ref] === brick
        ? []
        : [[placements.x[i], placements.z[i], placements.yPlates[i], placements.rot[i]]],
    );
  };
  editor.setPlacementMode("precise");
  await placeAt(editor, backend, brick, 0, 0);
  await settled();
  editor.setPlacementMode("assist");
  await chosen(editor, pin);
  backend.aim(x, 0);
  editor.pointerMove(0, 0);
  await settled();
  return {
    editor,
    settled,
    click,
    pins,
    hold: () => {
      answers.holding = true;
    },
    release: () => {
      answers.holding = false;
      for (const give of held.splice(0)) give();
    },
  };
}

it.each([
  { when: "after the preview settles", slow: false },
  { when: "at once while the layout worker is slow", slow: true },
])(
  "puts my pin back into the angled hole of my brick it was just undone from, clicking $when",
  async ({ slow }) => {
    const s = await holdingPinOver();
    s.click();
    await s.settled();
    const placed = s.pins();
    if (slow) s.hold();
    s.editor.undo(0);
    if (!slow) await s.settled();
    const undone = s.pins();
    s.click();
    s.release();
    await s.settled();

    expect({ placed, undone, again: s.pins() }).toEqual({
      placed: PIN_IN_HOLE,
      undone: [],
      again: PIN_IN_HOLE,
    });
  },
  TIMEOUT_MS,
);

it.each([
  {
    when: "beside an angled hole and a sideways one",
    bricks: [
      "1 0 0 -8 0 1 0 0 0 1 0 0 0 1 3033.dat",
      angledHole(-60),
      uprightHole(0),
      sidewaysHole(60),
    ],
    x: 0,
    refuseTurns: false,
  },
  {
    when: "beside an angled hole whose turned copy is refused",
    bricks: ["1 0 0 -8 0 1 0 0 0 1 0 0 0 1 3036.dat", angledHole(-30), uprightHole(30)],
    x: 20,
    refuseTurns: true,
  },
])(
  "stands my pin up in the upright hole I point at $when",
  async ({ bricks, x, refuseTurns }) => {
    const s = await holdingPinOver(bricks, x, refuseTurns);
    s.click();
    await s.settled();

    expect(s.pins().map((pose) => pose.slice(0, 3))).toEqual([[x, 0, 2]]);
  },
  TIMEOUT_MS,
);
