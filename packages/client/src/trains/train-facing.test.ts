import { STUD_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { placeAt, startAimedEditor, type AimedBackend } from "../edit/aimed-editor.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import type { IEditor } from "../edit/editor.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { RAIL_YARD } from "../tokens.ts";
import type { IRailYard } from "./rail-yard.ts";

const TRACK = trackToolId("ldraw:74746");
const LOCOMOTIVE = "omr:10133-1";
const START_LDU = -24 * STUD_LDU;
const BENDS = ["left", "left", "left", "right", "right", "right", "straight", "straight"] as const;
const STEP_LDU = 80;
const OFF_THE_LINE_LDU = 5000;
const SEAT_YAW = 2;
const RAY_FROM_LDU = 10_000;
const SLOPE = Math.SQRT1_2;
const TIMEOUT_MS = 120_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function bendingLine() {
  const { container, editor, backend } = await startAimedEditor();
  await chosen(editor, TRACK);
  backend.aim(START_LDU, 0);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  backend.aim(-START_LDU, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  for (const bend of BENDS) editor.extendTrack(bend, 0);
  editor.dropTrackEnd();
  await placeAt(editor, backend, LOCOMOTIVE, 0, 0);
  await chosen(editor, null);
  return { editor, backend, yard: container.get(RAIL_YARD) };
}

function headingOf(yard: IRailYard): number {
  const [train] = yard.trains();
  const seat = train ? yard.seatOf(train.handle) : null;
  if (!seat) throw new Error("no train stands on the rails");
  return seat.poses[SEAT_YAW] ?? Number.NaN;
}

function alongLine(yard: IRailYard): ReadonlyArray<readonly [number, number]> {
  const rails = yard.rails();
  const [train] = yard.trains();
  if (!rails || !train) throw new Error("no train stands on the rails");
  const { edge, offsetLdu } = train.head;
  const spot = new Float64Array(3);
  const at = new Float64Array(2);
  const points: Array<readonly [number, number]> = [];
  for (
    let ahead = 0;
    rails.network.advance(edge, offsetLdu, ahead, spot) >= ahead;
    ahead += STEP_LDU
  ) {
    rails.pointAt(spot[0] ?? 0, spot[1] ?? 0, at);
    points.push([at[0] ?? 0, at[1] ?? 0]);
  }
  return points;
}

function turnedDegrees(from: number, to: number): number {
  return Math.round((Math.acos(Math.cos(to - from)) * 180) / Math.PI);
}

function turnsRound(headings: ReadonlyArray<number>) {
  const turns = headings.slice(1).map((to, i) => turnedDegrees(headings[i] ?? 0, to));
  return { seats: headings.length, turnsRound: turns.some((degrees) => degrees > 90) };
}

function selectTrain(editor: IEditor, backend: AimedBackend): void {
  backend.aim(0, OFF_THE_LINE_LDU);
  editor.click(0, 0, 0);
  backend.aim(0, 0);
  editor.click(0, 0, 0);
  expect(editor.snapshot().selection?.primary.kind).toBe("train");
}

it(
  "keeps a train running the same way along the line it is dragged over or held over, through left-hand and right-hand bends",
  async () => {
    const { editor, backend, yard } = await bendingLine();
    const points = alongLine(yard);
    const placed: number[] = [];
    editor.undo(0);
    for (const [x, z] of [[0, 0] as const, ...points]) {
      const depth = editor.snapshot().history.undoDepth;
      await placeAt(editor, backend, LOCOMOTIVE, x, z);
      if (editor.snapshot().history.undoDepth === depth) continue;
      placed.push(headingOf(yard));
      editor.undo(0);
    }
    await placeAt(editor, backend, LOCOMOTIVE, 0, 0);
    await chosen(editor, null);
    const dragged: number[] = [headingOf(yard)];
    for (const [x, z] of points) {
      const depth = editor.snapshot().history.undoDepth;
      selectTrain(editor, backend);
      expect(editor.selectDragStart(0, 0, false)).toBe("move");
      backend.aim(x, z);
      editor.selectDragMove(0, 0);
      editor.selectDragEnd(0, 0, 0);
      if (editor.snapshot().history.undoDepth === depth) continue;
      dragged.push(headingOf(yard));
      editor.undo(0);
    }
    const seats = points.length + 1;
    expect([placed, dragged].map(turnsRound)).toEqual([
      { seats, turnsRound: false },
      { seats, turnsRound: false },
    ]);
  },
  TIMEOUT_MS,
);

it(
  "keeps a train that was turned round facing the way it stands when it is picked up by its roof",
  async () => {
    const { editor, backend, yard } = await bendingLine();
    const laid = headingOf(yard);
    selectTrain(editor, backend);
    editor.rotate(0);
    const standing = headingOf(yard);
    const [train] = yard.trains();
    const roof = train ? (yard.box(train.handle)?.maxY ?? 0) - STUD_LDU / 2 : 0;
    const slanted = vi.spyOn(backend, "rayThroughNdc").mockImplementation((_ndc, out) => {
      out.set([0, RAY_FROM_LDU, RAY_FROM_LDU - roof, 0, -SLOPE, -SLOPE]);
    });
    expect(editor.selectDragStart(0, 0, false)).toBe("move");
    slanted.mockRestore();
    backend.aim(4 * STUD_LDU, 0);
    editor.selectDragMove(0, 0);
    editor.selectDragEnd(0, 0, 0);
    expect({
      turned: turnedDegrees(laid, standing),
      moved: turnedDegrees(standing, headingOf(yard)),
    }).toEqual({ turned: 180, moved: 0 });
  },
  TIMEOUT_MS,
);
