import { allocationSession } from "@brr/config/allocation";
import { expect, it } from "vitest";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { PlacementHover } from "./placement-hover.ts";

const BASEPLATE = "ldraw:3811@2";
const MY_MODULE_FILE = "my-module.ldr";
const TABLE_QUARTERS = [
  [-320, -320],
  [320, -320],
  [-320, 320],
  [320, 320],
] as const;
const OFF_THE_PLATE_SEAMS_LDU = 100;
const BARE_TABLE_LDU = 4000;
const NEW_STUD_DX = [0, 20, 20, 0, -20, -20, -20, 0, 20];
const NEW_STUD_DZ = [0, 0, 20, 20, 20, 0, -20, -20, -20];
const NEW_STUD_WINDOWS = 5;
const NEW_STUD_WARM_WINDOWS = 12;
const NEW_STUD_WINDOW_MOVES = 450;
const NEW_STUD_BUDGET_MS = 180_000;

const MY_MODULE_ON_ITS_OWN_BASEPLATE = [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
];

function unsettled(placement: PlacementHover | null | undefined): boolean {
  return placement?.settled === false || placement?.turnSettled === false;
}

function medianOf(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

async function newStudLiftReading() {
  const { editor, backend } = await startAimedEditor();
  for (const [x, z] of TABLE_QUARTERS) await placeAt(editor, backend, BASEPLATE, x, z);
  const module = await importUsersBricks(editor, MY_MODULE_FILE, MY_MODULE_ON_ITS_OWN_BASEPLATE);
  await chosen(editor, module);
  const counted = { moves: 0, unsettled: 0, liftedPlates: 0 };
  const site = { x: 0, z: 0, move: 0 };
  const session = allocationSession(
    () => {
      const step = site.move++ % NEW_STUD_DX.length;
      backend.aim(site.x + (NEW_STUD_DX[step] ?? 0), site.z + (NEW_STUD_DZ[step] ?? 0));
      editor.pointerMove(0, 0);
      const placement = editor.snapshot().hover?.placement;
      counted.moves++;
      if (unsettled(placement)) counted.unsettled++;
      counted.liftedPlates += placement?.lifts.length ?? 0;
    },
    { windowCalls: NEW_STUD_WINDOW_MOVES, budgetMs: NEW_STUD_BUDGET_MS },
  );
  const movesAround = (x: number, z: number) => {
    site.x = x;
    site.z = z;
    site.move = 0;
    for (let move = 0; move < NEW_STUD_WINDOW_MOVES; move++) session.call();
  };
  const lifting: number[] = [];
  const bare: number[] = [];
  const liftTallies: Array<{ unsettled: number; liftedPerMove: number }> = [];
  const bareTallies: Array<{ unsettled: number; liftedPerMove: number }> = [];
  const tally = (x: number, z: number, bytes: number[], tallies: typeof liftTallies) => {
    counted.moves = 0;
    counted.unsettled = 0;
    counted.liftedPlates = 0;
    const stop = session.startAllocationWindow();
    movesAround(x, z);
    bytes.push(stop().young);
    tallies.push({
      unsettled: counted.unsettled,
      liftedPerMove: counted.liftedPlates / counted.moves,
    });
  };
  const clock = performance.now;
  const frozenAt = clock.call(performance);
  performance.now = () => frozenAt;
  try {
    for (let warm = 0; warm < NEW_STUD_WARM_WINDOWS; warm++) {
      movesAround(OFF_THE_PLATE_SEAMS_LDU, OFF_THE_PLATE_SEAMS_LDU);
      movesAround(BARE_TABLE_LDU, BARE_TABLE_LDU);
    }
    for (let window = 0; window < NEW_STUD_WINDOWS; window++) {
      tally(OFF_THE_PLATE_SEAMS_LDU, OFF_THE_PLATE_SEAMS_LDU, lifting, liftTallies);
      tally(BARE_TABLE_LDU, BARE_TABLE_LDU, bare, bareTallies);
    }
  } finally {
    performance.now = clock;
  }
  const apart = (medianOf(lifting) - medianOf(bare)) / NEW_STUD_WINDOW_MOVES;
  return {
    layout: editor.snapshot().engine.layout.state,
    wholeBytesPerMoveOverBareTable: Math.max(0, Math.floor(apart)),
    overPlates: liftTallies,
    overBareTable: bareTallies,
  };
}

function settledReading() {
  return {
    layout: "loaded",
    wholeBytesPerMoveOverBareTable: 0,
    overPlates: Array.from({ length: NEW_STUD_WINDOWS }, () => ({
      unsettled: 0,
      liftedPerMove: 4,
    })),
    overBareTable: Array.from({ length: NEW_STUD_WINDOWS }, () => ({
      unsettled: 0,
      liftedPerMove: 0,
    })),
  };
}

it(
  "holds my own module on its own baseplate over a field of plates, lifting 4 of them at every new stud, without allocating more per pointer move than the same moves over the bare table, on the layout module",
  async () => {
    expect(await newStudLiftReading()).toEqual(settledReading());
  },
  NEW_STUD_BUDGET_MS + 60_000,
);
