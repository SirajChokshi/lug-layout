import type { Container } from "inversify";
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

const disposals: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function start() {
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
  const started = await startAimedEditor((bound: Container) => {
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  disposals.push(() => started.editor.dispose());
  const release = (): void => {
    answers.holding = false;
    for (const give of held.splice(0)) give();
  };
  const settled = async (): Promise<void> => {
    for (let quiet = 0; quiet < 12; quiet++) {
      for (const frame of frames.splice(0)) frame(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 4));
      if (started.editor.layoutWaiting()) quiet = 0;
    }
  };
  const aim = (x: number, z: number): void => {
    started.backend.aim(x, z);
    started.editor.pointerMove(0, 0);
  };
  const click = (x: number, z: number): void => {
    aim(x, z);
    const press = started.editor.deferPointerGesture(0, 0);
    if (press === null) started.editor.click(0, 0, 0);
    else press.end(0, 0, 0, false, false);
  };
  return {
    ...started,
    hold: () => {
      answers.holding = true;
    },
    release,
    settled,
    aim,
    click,
  };
}

function poses(editor: IEditor) {
  const { placements } = editor.dump();
  return placements.x
    .map((x, i) => [x, placements.z[i], placements.rot[i]])
    .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0));
}

it("places each of my bricks at the turn it had when I clicked it while the layout worker was slow", async () => {
  const s = await start();
  const item = await importUsersBricks(s.editor, "my-plain-brick.ldr", [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ]);
  await chosen(s.editor, item);
  s.aim(0, 0);
  await s.settled();
  s.hold();
  s.editor.rotate(0);
  s.click(0, 0);
  s.editor.rotate(0);
  s.click(320, 0);
  s.click(640, 0);
  const waiting = poses(s.editor);
  s.release();
  await s.settled();

  expect({ waiting, placed: poses(s.editor), held: s.editor.snapshot().ghostRot }).toEqual({
    waiting: [],
    placed: [
      [0, 0, 1],
      [320, 0, 2],
      [640, 0, 2],
    ],
    held: 2,
  });
}, 120_000);

async function lay(delayed: boolean) {
  const s = await start();
  const item = await importUsersBricks(s.editor, "my-road.ldr", [
    "1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat",
  ]);
  await placeAt(s.editor, s.backend, item, 0, 0);
  await s.settled();
  await chosen(s.editor, item);
  s.aim(-800, -600);
  await s.settled();
  if (delayed) s.hold();
  for (const z of [660, -660]) {
    s.aim(40, z);
    if (!delayed) await s.settled();
    s.editor.rotate(0);
    if (!delayed) await s.settled();
    s.click(40, z);
    if (!delayed) await s.settled();
  }
  s.release();
  await s.settled();
  return poses(s.editor);
}

it("lays two of my roads the same way when I turn and place both before the layout worker answers as when I wait", async () => {
  const waited = await lay(false);
  expect(waited).toEqual([
    [0, 0, 0],
    [40, -640, 0],
    [40, 640, 2],
  ]);
  expect(await lay(true)).toEqual(waited);
}, 120_000);

it.each([
  {
    name: "road",
    lines: ["1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat"],
  },
  {
    name: "model",
    lines: ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat", "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat"],
  },
])(
  "keeps the turn of each click on my $name when I turn it and move on before the layout worker answers",
  async ({ lines }) => {
    const s = await start();
    const item = await importUsersBricks(s.editor, "my-turned-model.ldr", lines);
    await chosen(s.editor, item);
    s.aim(-800, -600);
    await s.settled();
    s.hold();
    s.click(0, 0);
    s.editor.rotate(0);
    s.click(640, 0);
    s.editor.rotate(0, -1);
    s.aim(-800, -1200);
    s.aim(640, 0);
    s.editor.rotate(0, -1);
    s.click(1280, 0);
    const waiting = poses(s.editor);
    s.release();
    await s.settled();

    expect({ waiting, placed: poses(s.editor), held: s.editor.snapshot().ghostRot }).toEqual({
      waiting: [],
      placed: [
        [0, 0, 0],
        [640, 0, 1],
        [1280, 0, 3],
      ],
      held: 3,
    });
  },
  120_000,
);

it.each([
  {
    end: "positive z",
    side: 1,
    direction: 1,
    expected: [
      [0, 0, 0],
      [40, -640, 0],
      [40, 640, 2],
    ],
  },
  {
    end: "negative z",
    side: -1,
    direction: -1,
    expected: [
      [0, 0, 0],
      [40, -640, 2],
      [40, 640, 0],
    ],
  },
] as const)(
  "keeps my imported road snapping when I move to the $end end and turn it before the layout worker answers",
  async ({ side, direction, expected }) => {
    const s = await start();
    const item = await importUsersBricks(s.editor, "my-road.ldr", [
      "1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat",
    ]);
    await placeAt(s.editor, s.backend, item, 0, 0);
    await s.settled();
    await chosen(s.editor, item);
    s.aim(-800, -600);
    await s.settled();

    s.hold();
    s.click(40, -660 * side);
    s.aim(40, 660 * side);
    s.editor.rotate(0, direction);
    s.release();
    await s.settled();
    s.click(40, 660 * side);
    await s.settled();

    expect(poses(s.editor)).toEqual(expected);
  },
  120_000,
);

it.each([
  {
    name: "official",
    custom: false,
    end: "positive z",
    side: 1,
    direction: 1,
    earlierClick: false,
    clickBeforeAnswer: true,
    expected: [
      [0, 0, 0],
      [0, 640, 2],
    ],
  },
  {
    name: "official",
    custom: false,
    end: "negative z",
    side: -1,
    direction: -1,
    earlierClick: true,
    clickBeforeAnswer: false,
    expected: [
      [0, -640, 2],
      [0, 0, 0],
      [0, 640, 0],
    ],
  },
  {
    name: "imported",
    custom: true,
    end: "positive z",
    side: 1,
    direction: 1,
    earlierClick: true,
    clickBeforeAnswer: false,
    expected: [
      [0, 0, 0],
      [40, -640, 0],
      [40, 640, 2],
    ],
  },
  {
    name: "imported",
    custom: true,
    end: "negative z",
    side: -1,
    direction: -1,
    earlierClick: false,
    clickBeforeAnswer: true,
    expected: [
      [0, 0, 0],
      [40, -640, 2],
    ],
  },
] as const)(
  "keeps the snap of my $name road when I turn it at the $end end and move away before the layout worker answers",
  async ({ custom, side, direction, earlierClick, clickBeforeAnswer, expected }) => {
    const s = await start();
    const item = custom
      ? await importUsersBricks(s.editor, "my-road.ldr", [
          "1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat",
        ])
      : "ldraw:44336p04@72";
    await placeAt(s.editor, s.backend, item, 0, 0);
    await s.settled();
    await chosen(s.editor, item);
    s.aim(-800, -600);
    await s.settled();

    s.hold();
    if (earlierClick) s.click(40, -660 * side);
    s.aim(40, 660 * side);
    s.editor.rotate(0, direction);
    s.aim(-800, -1200);
    s.aim(40, 660 * side);
    if (clickBeforeAnswer) s.click(40, 660 * side);
    s.release();
    await s.settled();
    if (!clickBeforeAnswer) {
      s.click(40, 660 * side);
      await s.settled();
    }

    expect(poses(s.editor)).toEqual(expected);
    s.editor.undo(0);
    await s.settled();
    expect(poses(s.editor)).toHaveLength(expected.length - 1);
    s.editor.redo(0);
    await s.settled();
    expect(poses(s.editor)).toEqual(expected);
  },
  120_000,
);

it.each([
  { name: "official", custom: false },
  { name: "imported", custom: true },
])(
  "keeps the turn I gave my $name road away from other roads when I then move to another road",
  async ({ custom }) => {
    const s = await start();
    const item = custom
      ? await importUsersBricks(s.editor, "my-road.ldr", [
          "1 72 0 0 0 0 0 1 0 1 0 -1 0 0 44336p04.dat",
        ])
      : "ldraw:44336p04@72";
    await placeAt(s.editor, s.backend, item, 0, 0);
    await s.settled();
    await chosen(s.editor, item);
    s.aim(1200, -1200);
    await s.settled();

    s.hold();
    s.editor.rotate(0);
    s.aim(40, 660);
    s.click(40, 660);
    s.release();
    await s.settled();

    expect(poses(s.editor)).toEqual([
      [0, 0, 0],
      [0, 640, 1],
    ]);
  },
  120_000,
);

async function delayedTrackStroke() {
  const s = await start();
  const track = "track:ldraw:74746";
  await chosen(s.editor, track);
  s.aim(-960, 0);
  await s.settled();
  s.hold();
  s.aim(-960, 0);
  const press = s.editor.deferPointerGesture(0, 0);
  if (press === null) s.editor.dragStart(0, 0);
  s.aim(320, 0);
  if (press === null) {
    s.editor.dragMove(0, 0);
    s.editor.dragEnd(0, 0, 0);
  } else {
    press.move(0, 0, true, false);
    press.end(0, 0, 0, true, false);
  }
  expect(s.editor.dump().laidTrack).toHaveLength(0);
  expect(s.editor.layoutWaiting()).toBe(true);
  return { ...s, track };
}

it("keeps my track stroke and puts down the track tool when I put it down before the layout worker answers", async () => {
  const s = await delayedTrackStroke();
  expect(() => s.editor.putDownTrack()).not.toThrow();
  s.release();
  await s.settled();

  expect({
    track: s.editor.dump().laidTrack.map((piece) => piece.position[0]),
    mode: s.editor.snapshot().mode,
    active: s.editor.snapshot().activeItem,
  }).toEqual({
    track: ["-48", "-32", "-16", "0"],
    mode: "select",
    active: null,
  });
}, 60_000);

it("holds the track tool I pick again after putting it down while my track stroke waits for the layout worker", async () => {
  const s = await delayedTrackStroke();
  s.editor.putDownTrack();
  s.editor.chooseItem(s.track);
  s.release();
  await s.settled();

  expect({
    track: s.editor.dump().laidTrack.map((piece) => piece.position[0]),
    mode: s.editor.snapshot().mode,
    active: s.editor.snapshot().activeItem,
  }).toEqual({
    track: ["-48", "-32", "-16", "0"],
    mode: "track",
    active: s.track,
  });
}, 60_000);
