import { afterAll, expect, it, vi } from "vitest";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { placementFeedback } from "./placement-feedback.ts";

const TRACK_ITEM = "track:ldraw:74746";
const STRAIGHT_LDU = 320;
const BRICK_LDU = 24;
const BRICK_LENGTH_LDU = 80;
const BRIDGE_LDU = 4 * BRICK_LDU;
const BRIDGE_PLATES = 12;
const APART_LDU = 640;
const BESIDE_THE_BRIDGE_LDU = 160;
const RUN_STRAIGHTS = 10;
const VIADUCT_ROWS_LDU = [-60, -20, 20, 60];
const ROOF_ENDS_LDU = [-360, 360] as const;
const ROOF_SIDES_LDU = [-140, 140] as const;
const ROOF_TOP_PLATES = BRIDGE_PLATES + 3;
const CURSOR_ASIDE_LDU = 40;
const TIMEOUT_MS = 120_000;

afterAll(() => {
  vi.unstubAllGlobals();
});

function straightAt(xLdu: number, upLdu: number, zLdu: number): string {
  return `1 72 ${xLdu} ${-upLdu} ${zLdu} 1 0 0 0 1 0 0 0 1 74746.dat`;
}

function pierAt(xLdu: number, zLdu: number): ReadonlyArray<string> {
  return Array.from(
    { length: BRIDGE_LDU / BRICK_LDU },
    (_v, k) => `1 4 ${xLdu} ${-BRICK_LDU * (k + 1)} ${zLdu} 1 0 0 0 1 0 0 0 1 3001.dat`,
  );
}

function lineUnderABridge(bridgeFirst: boolean, piersZLdu = APART_LDU): ReadonlyArray<string> {
  const ground = [0, STRAIGHT_LDU].map((x) => straightAt(x, 0, 0));
  const bridge = [0, STRAIGHT_LDU].map((x) => straightAt(x, BRIDGE_LDU, APART_LDU));
  const piers = [-120, 120, 200, 440].flatMap((x) => pierAt(x, piersZLdu));
  return bridgeFirst ? [...bridge, ...ground, ...piers] : [...ground, ...bridge, ...piers];
}

function viaductUnderTheRun(): ReadonlyArray<string> {
  const piers = (RUN_STRAIGHTS * STRAIGHT_LDU) / BRICK_LENGTH_LDU;
  return Array.from({ length: piers }, (_v, k) => (k - (piers - 1) / 2) * BRICK_LENGTH_LDU).flatMap(
    (x) => VIADUCT_ROWS_LDU.flatMap((z) => pierAt(x, z)),
  );
}

function roofOverTheRun(): ReadonlyArray<string> {
  const corners = ROOF_ENDS_LDU.flatMap((x) => ROOF_SIDES_LDU.flatMap((z) => pierAt(x, z)));
  const [left, right] = ROOF_ENDS_LDU;
  const [back, front] = ROOF_SIDES_LDU;
  const deck: string[] = [];
  for (let x = left; x <= right; x += BRICK_LENGTH_LDU) {
    for (let z = back; z <= front; z += BRICK_LENGTH_LDU / 2) {
      deck.push(`1 4 ${x} ${-BRIDGE_LDU - BRICK_LDU} ${z} 1 0 0 0 1 0 0 0 1 3001.dat`);
    }
  }
  return [...corners, ...deck];
}

async function droppedOnTheRunAtZero(
  runsZLdu: ReadonlyArray<number>,
  file: string,
  bricks: ReadonlyArray<string>,
  asideLdu: number,
  { viaduct, roof }: Partial<Record<"viaduct" | "roof", ReadonlyArray<string>>> = {},
) {
  let drawFrame: FrameRequestCallback | undefined;
  const { editor, backend } = await startAimedEditor(() => {
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      drawFrame = draw;
      return 1;
    });
  });
  const stood = async (name: string, own: ReadonlyArray<string>) =>
    placeAt(editor, backend, await importUsersBricks(editor, name, own), 0, 0);
  if (viaduct) await stood("my-viaduct.ldr", viaduct);
  editor.chooseItem(TRACK_ITEM);
  const half = (RUN_STRAIGHTS / 2) * STRAIGHT_LDU;
  for (const z of runsZLdu) {
    if (viaduct && z === 0) editor.raiseTrack(BRIDGE_PLATES);
    backend.aim(-half, z);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    for (let x = -half; x <= half; x += STRAIGHT_LDU / 4) {
      backend.aim(x, z);
      editor.dragMove(0, 0);
    }
    editor.dragEnd(0, 0, 0);
  }
  if (roof) await stood("my-station-roof.ldr", roof);
  const before = editor.dump();
  await chosen(editor, await importUsersBricks(editor, file, bricks));
  backend.aim(0, asideLdu);
  editor.pointerMove(0, 0);
  const told = await vi.waitFor(() => {
    drawFrame?.(performance.now());
    const lines = placementFeedback(editor.snapshot())?.lines.map((line) => line.text);
    expect(lines).not.toContain("Finding a fit…");
    return lines;
  });
  editor.click(0, 0, 0);
  const after = editor.dump();
  const table = before.trackEnds[0]?.yPlates ?? 0;
  const endsOf = (dump: typeof after) =>
    dump.trackEnds
      .map(({ xLdu, zLdu, yPlates }) => ({ xLdu, zLdu, up: yPlates - table }))
      .toSorted((a, b) => a.up - b.up || a.zLdu - b.zLdu || a.xLdu - b.xLdu);
  return {
    told,
    laid: before.laidTrack.length,
    replaced: before.laidTrack.length - after.laidTrack.length,
    endsBefore: endsOf(before),
    endsAfter: endsOf(after),
  };
}

const GROUND_LINE_JOINED = expect.arrayContaining([
  "Click replaces 2 track pieces laid there",
  expect.stringMatching(/^track joins at 2 of 4 ends/u),
]);

function lineEndsAt(zLdu: number, up: number) {
  return [-STRAIGHT_LDU, STRAIGHT_LDU].map((xLdu) => ({ xLdu, zLdu, up }));
}

it.each([
  { aside: CURSOR_ASIDE_LDU, bridgeFirst: false },
  { aside: -CURSOR_ASIDE_LDU, bridgeFirst: false },
  { aside: CURSOR_ASIDE_LDU, bridgeFirst: true },
  { aside: -CURSOR_ASIDE_LDU, bridgeFirst: true },
])(
  "drops a user's line under a bridge into a laid ground run by its ground line, with the cursor $aside LDU off the run and the bridge listed first in their file: $bridgeFirst",
  async ({ aside, bridgeFirst }) => {
    const { told, laid, replaced, endsBefore, endsAfter } = await droppedOnTheRunAtZero(
      [0],
      "my-line-under-a-bridge.ldr",
      lineUnderABridge(bridgeFirst),
      aside,
    );

    expect(laid).toBe(RUN_STRAIGHTS);
    expect({ told, replaced, endsAfter }).toEqual({
      told: GROUND_LINE_JOINED,
      replaced: 2,
      endsAfter: [...endsBefore, ...lineEndsAt(Math.sign(aside) * APART_LDU, BRIDGE_PLATES)],
    });
  },
  TIMEOUT_MS,
);

it.each([1, -1])(
  "carries a user's bridge over a second laid run when the builder aims at that side of the first, and lifts nothing from the second: side %s",
  async (side) => {
    const { told, laid, replaced, endsBefore, endsAfter } = await droppedOnTheRunAtZero(
      [0, side * APART_LDU],
      "my-bridge-over-a-second-line.ldr",
      lineUnderABridge(false, APART_LDU + BESIDE_THE_BRIDGE_LDU),
      side * CURSOR_ASIDE_LDU,
    );

    expect(laid).toBe(2 * RUN_STRAIGHTS);
    expect({ told, replaced, endsAfter }).toEqual({
      told: GROUND_LINE_JOINED,
      replaced: 2,
      endsAfter: [...endsBefore, ...lineEndsAt(side * APART_LDU, BRIDGE_PLATES)],
    });
  },
  TIMEOUT_MS,
);

it.each([
  { side: 1, bridgeFirst: false, runBeside: true },
  { side: -1, bridgeFirst: true, runBeside: true },
  { side: 1, bridgeFirst: true, runBeside: false },
  { side: -1, bridgeFirst: false, runBeside: false },
])(
  "joins a user's bridge into a run on their own viaduct and stands the model on the table, its ground line in the run beside when there is one: $runBeside, on side $side, with the bridge listed first in their file: $bridgeFirst",
  async ({ side, bridgeFirst, runBeside }) => {
    const beside = side * APART_LDU;
    const { told, laid, replaced, endsBefore, endsAfter } = await droppedOnTheRunAtZero(
      runBeside ? [beside, 0] : [0],
      "my-bridge-beside-a-viaduct.ldr",
      lineUnderABridge(bridgeFirst, APART_LDU + BESIDE_THE_BRIDGE_LDU),
      side * CURSOR_ASIDE_LDU,
      { viaduct: viaductUnderTheRun() },
    );
    const runs = runBeside ? 2 : 1;

    expect(laid).toBe(runs * RUN_STRAIGHTS);
    expect({ told, replaced, endsAfter }).toEqual({
      told: expect.arrayContaining([
        `Click replaces ${2 * runs} track pieces laid there`,
        expect.stringMatching(new RegExp(`^track joins at ${2 * runs} of 4 ends`, "u")),
      ]),
      replaced: 2 * runs,
      endsAfter: runBeside ? endsBefore : [...lineEndsAt(beside, -BRIDGE_PLATES), ...endsBefore],
    });
  },
  TIMEOUT_MS,
);

it(
  "stands a user's own straight run on their station roof when the builder points at the roof, and leaves the run laid under it alone",
  async () => {
    const { told, replaced, endsBefore, endsAfter } = await droppedOnTheRunAtZero(
      [0],
      "my-two-straights.ldr",
      [0, STRAIGHT_LDU].map((x) => straightAt(x, 0, 0)),
      0,
      { roof: roofOverTheRun() },
    );

    expect({ told, replaced, endsAfter }).toEqual({
      told: expect.arrayContaining(["track joins at 0 of 2 ends"]),
      replaced: 0,
      endsAfter: [...endsBefore, ...lineEndsAt(0, ROOF_TOP_PLATES)],
    });
  },
  TIMEOUT_MS,
);
