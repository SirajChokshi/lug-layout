import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { zeta16ToStuds } from "@brr/math";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import { TrackEditSession, blueprintId } from "./track-edit-session.ts";
import { TRACK_REASON } from "./track-reasons.ts";

const NINE_VOLT = "ldraw:74746";
const STUD = 20;
const HALF_TURN = 8;
const BESIDE_STUDS = 8;
const SWEEP_STUDS = 4;
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 60;
const WINDOWS = 30;
const QUIET_WINDOWS: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));
const USERS_LOOP = "my-own-9v-loop.ldr";
const OFF_LATTICE_LOOP = "my-own-9v-loop-off-lattice.ldr";
const SHORT_LOOP = "my-own-short-9v-loop.ldr";
const SWITCH_PIECE = /^ldraw:7554[12]/u;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function withUsersLoop(name = USERS_LOOP) {
  const { editor, backend } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const file = new URL(`../../../import/test-data/${name}`, import.meta.url);
  expect(await editor.importModelFile({ name, bytes: new Uint8Array(readFileSync(file)) })).toBe(
    true,
  );
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await vi.waitFor(() => {
    expect(editor.dump().studChecks).toBe(0);
    expect(editor.snapshot().track?.unsupported).not.toBeNull();
  });
  const session = editor["tracks"];
  if (!(session instanceof TrackEditSession))
    throw new Error("the track session isn't the real one");
  const track = session["trackWorld"].drawing();
  if (!track) throw new Error("there is no track drawing");
  return { editor, backend, session, track };
}

it("moves a held oval beside a laid oval without allocating, with inlining off, once the outer loops are known", async () => {
  const { editor, backend, session, track } = await withUsersLoop();
  const combined = track["combined"];
  const sides: number[] = [];
  for (let p = 0; p < combined.count; p++) {
    const pose = combined.pose(p);
    if (pose.heading % HALF_TURN === 0)
      sides.push(zeta16ToStuds(pose.position).z + combined.frame(p).zLdu / STUD);
  }
  expect(sides.length).toBeGreaterThan(0);
  const top = Math.min(...sides);
  editor.chooseItem(blueprintId("oval", NINE_VOLT));
  const z = (top - BESIDE_STUDS) * STUD;
  backend.aim(0, z);
  editor.pointerMove(0, 0);
  expect(session["held"]?.outerApart ?? null).not.toBeNull();
  let step = 0;
  const windows = allocationWindows(
    () => {
      const x = ((step % (2 * SWEEP_STUDS + 1)) - SWEEP_STUDS) * STUD;
      step++;
      session.showHeld(true, x, z, x, z);
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );
  expect(windows).toEqual(QUIET_WINDOWS);
}, 240_000);

it("refuses an outer loop beside an imported 9V loop a fraction of an LDU off the lattice, and says why in the hint", async () => {
  const { editor, backend, session, track } = await withUsersLoop(OFF_LATTICE_LOOP);
  const combined = track["combined"];
  const frames = Array.from({ length: combined.count }, (_, p) => combined.frame(p));
  expect(
    frames.some(
      (frame) => !Number.isInteger(frame.xLdu / STUD) || !Number.isInteger(frame.zLdu / STUD),
    ),
  ).toBe(true);
  const sides: number[] = [];
  for (let p = 0; p < combined.count; p++) {
    const pose = combined.pose(p);
    if (pose.heading % HALF_TURN === 0)
      sides.push(zeta16ToStuds(pose.position).z + combined.frame(p).zLdu / STUD);
  }
  const top = Math.min(...sides);
  editor.chooseItem(blueprintId("oval", NINE_VOLT));
  const z = Math.round(top - BESIDE_STUDS) * STUD;
  backend.aim(0, z);
  editor.pointerMove(0, 0);
  const held = session["held"];
  expect(held?.outerApart ?? null).toBeNull();
  expect(held?.outerRefusal).toBe("off-lattice");
  expect(held?.blocked?.code).toBe(TRACK_REASON.outerLoopOffLattice);
  expect(held?.blocked ? reasonText(held.blocked) : "").toBe(
    "the loop beside it sits off the stud lattice, so no outer loop can sit beside it",
  );
}, 240_000);

it("lays an outer oval beside my own short 9V loop, then a passing siding held over the outer loop's straight shortens itself to cut in", async () => {
  const { editor, backend, session, track } = await withUsersLoop(SHORT_LOOP);
  const combined = track["combined"];
  const sides: number[] = [];
  for (let p = 0; p < combined.count; p++) {
    const pose = combined.pose(p);
    if (pose.heading % HALF_TURN === 0)
      sides.push(zeta16ToStuds(pose.position).z + combined.frame(p).zLdu / STUD);
  }
  const top = Math.min(...sides);
  editor.chooseItem(blueprintId("oval", NINE_VOLT));
  backend.aim(0, (top - BESIDE_STUDS) * STUD);
  editor.pointerMove(0, 0);
  const outer = session["held"];
  const outerLabel = editor.snapshot().track?.held?.label ?? "";
  editor.click(0, 0, 0);
  const laid = editor.dump().laidTrack;
  const outerStraight = laid.filter((piece) => piece.ref === NINE_VOLT && piece.heading === 0);
  const outerZ = Number(outerStraight[0]?.position[4] ?? 0) * STUD;
  editor.chooseItem(blueprintId("passing-siding", NINE_VOLT));
  backend.aim(0, outerZ);
  editor.pointerMove(0, 0);
  const siding = session["held"];
  const sidingLabel = editor.snapshot().track?.held?.label ?? "";
  editor.click(0, 0, 0);
  const cut = editor.dump();

  expect(outer?.outerApart).toBe(2);
  expect(outerLabel).toMatch(/^Outer oval · beside the laid loop/u);
  expect(outerStraight.every((piece) => Number(piece.position[4]) * STUD === outerZ)).toBe(true);
  expect(siding?.source).toMatchObject({ blueprint: "passing-siding", size: 0 });
  expect(siding?.wanted).toMatchObject({ blueprint: "passing-siding", size: 2 });
  expect(siding?.snap?.replaces.size).toBe(outerStraight.length);
  expect(siding?.blocked).toBeNull();
  expect(sidingLabel).toMatch(/^Passing siding · 96 studs long/u);
  expect(cut.laidTrack.filter((piece) => SWITCH_PIECE.test(piece.ref))).toHaveLength(2);
  expect(cut.trackEnds).toHaveLength(0);
}, 240_000);
