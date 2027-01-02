import { afterEach, expect, it, vi } from "vitest";
import { Builder, type Parts } from "./quick-clicks.test-support.ts";

const TEST_TIMEOUT_MS = 120_000;
const SPOT = { x: 640, z: 640 };
const TRACK: Parts = {
  bricks: [["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]],
  items: ["track-piece:ldraw:74746"],
};

const builders: Builder[] = [];

afterEach(() => {
  for (const builder of builders.splice(0)) builder.editor.dispose();
  vi.unstubAllGlobals();
});

function enter({ editor }: Builder): void {
  editor.inOrder(() => editor.aimKeyboard({ kind: "keyboard-step", cell: SPOT, dx: 0, dz: 0 }));
  editor.inOrder(() => editor.commitKeyboard(0), false, "click");
}

it.each([
  {
    how: "placed with Enter",
    place: (builder: Builder) => {
      enter(builder);
      builder.editor.inOrder(() => builder.act({ kind: "pick", part: 0 }));
      enter(builder);
    },
  },
  {
    how: "dropped from the library",
    place: (builder: Builder) => {
      builder.act({ kind: "click", ...SPOT });
      builder.dragIn(0, SPOT.x, SPOT.z);
    },
  },
])(
  "stands a brick $how on the track piece laid just before it while the layout worker waits",
  async ({ place }) => {
    const builder = await Builder.start(TRACK);
    builders.push(builder);
    builder.hold();
    builder.act({ kind: "pick", part: 1 });
    place(builder);
    await builder.give();

    expect(builder.layout()).toEqual([
      "ldraw:74746 at 32,0,0,0,32,0,0,0 up 0 heading 0",
      "part 0 at 640,640 up 1 turned 0",
    ]);
  },
  TEST_TIMEOUT_MS,
);
