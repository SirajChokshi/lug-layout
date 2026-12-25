import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { declareOutsideParts } from "../import/in-thread-importer.test-support.ts";
import type { SeatMove } from "../trains/rail-yard.ts";
import {
  importUsersBricks,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { pieceTranslated, translated } from "./group-transform.ts";
import { trackToolId } from "./track-edit-session.ts";

const STUD_LDU = 20;
const STRAIGHTS = 8;
const STRAIGHT_STUDS = 16;
const RUN_HALF_LDU = (STRAIGHTS * STRAIGHT_STUDS * STUD_LDU) / 2;
const RUN_DRAG_STEPS = 32;
const TRACK_TOOL = trackToolId("ldraw:74746");
const MODULE = "my-track-module.ldr";
const MODULE_BRICK_Z_LDU = 140;
const WAGONS_FILE = "my-container-and-tank-wagons.ldr";
const WAGONS_ROOF = "ldraw:3048a";
const WAGONS = new URL(`../../../import/test-data/${WAGONS_FILE}`, import.meta.url);
const STUD_STEPS: ReadonlyArray<readonly [number, number]> = [
  [STUD_LDU, 0],
  [2 * STUD_LDU, 0],
  [2 * STUD_LDU, STUD_LDU],
  [STUD_LDU, STUD_LDU],
  [0, STUD_LDU],
  [-STUD_LDU, STUD_LDU],
  [-STUD_LDU, 0],
  [-STUD_LDU, -STUD_LDU],
];
const RIDING_WINDOWS = { windowCalls: 48, warmWindows: 90, windows: 7 };
const QUIET_WINDOW: HeapAllocation = { young: 0, old: 0, collections: 0 };
const IMPORT_TIMEOUT_MS = 60_000;
const RIDING_TIMEOUT_MS = 240_000;

function myTrackModule(): ReadonlyArray<string> {
  const lines: string[] = [];
  for (let i = 0; i < STRAIGHTS; i++) {
    lines.push(`1 0 ${i * STRAIGHT_STUDS * STUD_LDU} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`);
  }
  lines.push(`1 4 0 -24 ${MODULE_BRICK_Z_LDU} 1 0 0 0 1 0 0 0 1 3001.dat`);
  return lines;
}

async function importMyWagons(editor: Editor): Promise<string> {
  declareOutsideParts(WAGONS_FILE, [WAGONS_ROOF]);
  const bytes = new Uint8Array(await readFile(WAGONS));
  expect(await editor.importModelFile({ name: WAGONS_FILE, bytes })).toBe(true);
  await expect.poll(() => editor.snapshot().studChecks, { timeout: IMPORT_TIMEOUT_MS }).toBe(0);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${WAGONS_FILE} didn't import`);
  return item;
}

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function layStraightRun(editor: Editor, backend: AimedBackend): void {
  editor.chooseItem(TRACK_TOOL);
  backend.aim(-RUN_HALF_LDU, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= RUN_DRAG_STEPS; step++) {
    backend.aim(-RUN_HALF_LDU + (2 * RUN_HALF_LDU * step) / RUN_DRAG_STEPS, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

function trackExtent(editor: Editor) {
  const ends = editor.trackRoutes().flatMap((route) => [route.from, route.to]);
  const zs = ends.map((end) => end.zLdu);
  const minX = Math.min(...ends.map((end) => end.xLdu));
  const maxX = Math.max(...ends.map((end) => end.xLdu));
  return {
    middleX: (minX + maxX) / 2,
    grabX: minX + STRAIGHT_STUDS * STUD_LDU,
    z: zs.reduce((sum, z) => sum + z, 0) / zs.length,
  };
}

function grabbed(editor: Editor, backend: AimedBackend, x: number, z: number) {
  backend.aim(x, z);
  editor.selectDragStart(0, 0, false);
  backend.aim(x + STUD_LDU, z);
  editor.selectDragMove(0, 0);
  const held = editor["gesture"];
  if (held?.kind !== "move") throw new Error("the selection isn't held");
  return held;
}

async function myWagonsAboardMyTrackModule() {
  const { editor, backend } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const module = await importUsersBricks(editor, MODULE, myTrackModule());
  await placeAt(editor, backend, module, 0, 0);
  const track = trackExtent(editor);
  const wagons = await importMyWagons(editor);
  await placeAt(editor, backend, wagons, track.middleX, track.z);
  editor.chooseItem(null);
  backend.aim(track.grabX, track.z);
  editor.click(0, 0, 0);
  backend.aim(track.middleX, track.z);
  editor.toggleSelected(0, 0);
  return { editor, backend, track };
}

async function myWagonsOnALaidRun() {
  const { editor, backend } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  layStraightRun(editor, backend);
  const track = trackExtent(editor);
  const wagons = await importMyWagons(editor);
  await placeAt(editor, backend, wagons, track.middleX, track.z);
  editor.chooseItem(null);
  editor.selectAll();
  return { editor, backend, track };
}

function ridingWhileDragged(
  editor: Editor,
  backend: AimedBackend,
  track: ReturnType<typeof trackExtent>,
) {
  const standing = editor.snapshot().trains.map((train) => train.onRails);
  const tally = editor.snapshot().selection?.tally;
  const held = grabbed(editor, backend, track.grabX, track.z);
  const targets = STUD_STEPS.map(([dx, dz]) => ({
    modelPoses: held.models.map((member) => translated(member.pose, dx, dz)),
    piecePoses: held.pieces.map((piece) => pieceTranslated(piece.pose, dx, dz)),
  }));
  const seatMove: { -readonly [K in keyof SeatMove]: SeatMove[K] } = {
    turn: 0,
    fromX: 0,
    fromZ: 0,
    toX: 0,
    toZ: 0,
    liftLdu: 0,
  };
  const rider = held.trains[0];
  const seatsMoved = targets.filter(
    (target) => rider !== undefined && editor["ridingMove"](held, rider, target, seatMove),
  ).length;
  let step = 0;
  let refused = 0;
  const move = (): void => {
    const target = targets[step];
    if (!target) return;
    if (editor["ridingRefusal"](held, target) !== null) refused++;
    step = (step + 1) % targets.length;
  };

  const windows = allocationWindows(move, RIDING_WINDOWS);

  return {
    standing,
    selected: { models: tally?.models, pieces: tally?.pieces, trains: tally?.trains },
    held: {
      models: held.models.length,
      pieces: held.pieces.length,
      trains: held.trains.map((train) => train.selected),
    },
    seatsMoved,
    refused,
    windows,
  };
}

const QUIET_WINDOWS = Array.from({ length: RIDING_WINDOWS.windows }, () => QUIET_WINDOW);

it(
  "checks a user's own wagons riding a user's own eight-straight track module, picked with it and dragged as a group, stud after stud, allocating nothing in either generation and collecting nothing once warm",
  async () => {
    const { editor, backend, track } = await myWagonsAboardMyTrackModule();

    expect(ridingWhileDragged(editor, backend, track)).toEqual({
      standing: [true],
      selected: { models: 1, pieces: 0, trains: 1 },
      held: { models: 1, pieces: 0, trains: [true] },
      seatsMoved: STUD_STEPS.length,
      refused: 0,
      windows: QUIET_WINDOWS,
    });
  },
  RIDING_TIMEOUT_MS,
);

it(
  "checks a user's own wagons riding along unselected on a laid straight run dragged whole, stud after stud, allocating nothing in either generation and collecting nothing once warm",
  async () => {
    const { editor, backend, track } = await myWagonsOnALaidRun();

    expect(ridingWhileDragged(editor, backend, track)).toEqual({
      standing: [true],
      selected: { models: 0, pieces: STRAIGHTS, trains: 0 },
      held: { models: 0, pieces: STRAIGHTS, trains: [false] },
      seatsMoved: STUD_STEPS.length,
      refused: 0,
      windows: QUIET_WINDOWS,
    });
  },
  RIDING_TIMEOUT_MS,
);
