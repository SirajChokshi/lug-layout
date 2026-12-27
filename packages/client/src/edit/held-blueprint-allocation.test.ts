import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { zeta16, zeta16ToStuds } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { startAimedEditor, type AimedBackend } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import type { TrackBlueprint } from "./track-drawing.ts";
import { TrackEditSession, blueprintId } from "./track-edit-session.ts";
import { TRACK_REASON } from "./track-reasons.ts";

type Ground = readonly [number, number];

const NINE_VOLT = "ldraw:74746";
const STUD = 20;
const TABLE_ACROSS = 8;
const TABLE_DEEP = 6;
const BASEPLATE_PITCH_LDU = 640;
const HALF_TURN = 8;
const FREE_SWEEP_STUDS = 10;
const CROSSOVER_SWEEP_STUDS = 160;
const CROSSOVER_SWEEP_STEP_STUDS = 4;
const MIN_SNAPS = 2;
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 60;
const WINDOWS = 30;
const QUIET_WINDOWS: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";

async function concreteEditor(): Promise<{ editor: Editor; backend: AimedBackend }> {
  const { editor, backend } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  return { editor, backend };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function usersTable(name: string): Uint8Array {
  const plates: string[] = [];
  for (let across = 0; across < TABLE_ACROSS; across++) {
    for (let deep = 0; deep < TABLE_DEEP; deep++) {
      const x = (across - (TABLE_ACROSS - 1) / 2) * BASEPLATE_PITCH_LDU;
      const z = (deep - (TABLE_DEEP - 1) / 2) * BASEPLATE_PITCH_LDU;
      plates.push(`1 2 ${x} 0 ${z} 1 0 0 0 1 0 0 0 1 3811.dat`);
    }
  }
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...plates,
      "",
    ].join("\n"),
  );
}

async function onUsersTable() {
  const { editor, backend } = await concreteEditor();
  const name = "my-big-table.ldr";
  expect(await editor.importModelFile({ name, bytes: usersTable(name) })).toBe(true);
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

function lay(editor: Editor, backend: AimedBackend, blueprint: TrackBlueprint, at: Ground): void {
  editor.chooseItem(blueprintId(blueprint, NINE_VOLT));
  backend.aim(...at);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function heldSample(session: TrackEditSession) {
  const held = session["held"];
  const snap = held?.snap;
  const aim = held?.aim;
  if (!held || !snap || !aim) throw new Error("no blueprint is held at a snap");
  return { held, snap, aim };
}

type HeldSample = ReturnType<typeof heldSample>;

interface WantedSnap {
  readonly insertion: boolean;
  readonly onLaid: boolean;
}

function checkedPastTheCursor(session: TrackEditSession, wanted: WantedSnap): HeldSample | null {
  const sample = heldSample(session);
  const { held, snap, aim } = sample;
  const track = session["trackWorld"].drawing();
  const under = track?.laidPieceUnder(aim.latticeX, aim.latticeZ) ?? null;
  const qualifies =
    held.blocked?.code === TRACK_REASON.crossesPiece &&
    held.onLaid === wanted.onLaid &&
    snap.replaces.size > 0 === wanted.insertion &&
    (under === null || !session["laidPieces"].has(under));
  return qualifies ? sample : null;
}

function sampled(
  editor: Editor,
  backend: AimedBackend,
  session: TrackEditSession,
  points: ReadonlyArray<Ground>,
  wanted: WantedSnap,
): ReadonlyArray<HeldSample> {
  const samples: HeldSample[] = [];
  for (const at of points) {
    backend.aim(...at);
    editor.pointerMove(0, 0);
    const sample = checkedPastTheCursor(session, wanted);
    if (sample && !samples.some((known) => known.snap.placement === sample.snap.placement)) {
      samples.push(sample);
    }
  }
  return samples;
}

function innerAndOuterSides(editor: Editor): { readonly inner: Ground; readonly outer: Ground } {
  const sides = new Map<number, number[]>();
  for (const record of editor.dump().laidTrack) {
    if (record.ref !== NINE_VOLT || record.heading % HALF_TURN !== 0) continue;
    const { x, z } = zeta16ToStuds(zeta16(record.position.map(BigInt)));
    sides.set(z, [...(sides.get(z) ?? []), x]);
  }
  const [outer, inner] = [...sides]
    .toSorted(([a], [b]) => a - b)
    .map(([z, xs]): Ground => [(xs.reduce((sum, x) => sum + x, 0) / xs.length) * STUD, z * STUD]);
  if (!outer || !inner) throw new Error("the double oval has no near sides");
  return { inner, outer };
}

function windowsPerSnapChange(
  session: TrackEditSession,
  samples: ReadonlyArray<HeldSample>,
): ReadonlyArray<HeapAllocation> {
  const track = session["trackWorld"].drawing();
  if (!track) throw new Error("there is no track drawing");
  let next = 0;
  return allocationWindows(
    () => {
      const sample = samples[next];
      if (!sample) throw new Error("no sample to check");
      next = next + 1 === samples.length ? 0 : next + 1;
      session["sitsOnLaid"](track, sample.held, sample.snap, sample.aim);
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );
}

function verdicts(session: TrackEditSession, samples: ReadonlyArray<HeldSample>): boolean[] {
  const track = session["trackWorld"].drawing();
  if (!track) throw new Error("there is no track drawing");
  const seen = new Set(
    samples.map((sample) => session["sitsOnLaid"](track, sample.held, sample.snap, sample.aim)),
  );
  return [...seen];
}

async function crossoverJustLaid() {
  const placed = await onUsersTable();
  const { editor, backend } = placed;
  lay(editor, backend, "double-oval", [0, 0]);
  const { inner, outer } = innerAndOuterSides(editor);
  lay(editor, backend, "crossover", inner);
  const points: Ground[] = [];
  for (
    let along = -CROSSOVER_SWEEP_STUDS;
    along <= CROSSOVER_SWEEP_STUDS;
    along += CROSSOVER_SWEEP_STEP_STUDS
  ) {
    for (const z of [inner[1], (inner[1] + outer[1]) / 2, outer[1]]) {
      points.push([inner[0] + along * STUD, z]);
    }
  }
  return { ...placed, points };
}

it("checks a double oval just laid on a user's own table against what it laid without allocating, with inlining off, while the held one moves stud by stud inside it", async () => {
  const { editor, backend, session } = await onUsersTable();
  lay(editor, backend, "double-oval", [0, 0]);
  const points: Ground[] = [];
  for (let x = -FREE_SWEEP_STUDS; x <= FREE_SWEEP_STUDS; x++) points.push([x * STUD, STUD]);
  const samples = sampled(editor, backend, session, points, { insertion: false, onLaid: true });

  const windows = windowsPerSnapChange(session, samples);

  expect({
    snaps: samples.length >= MIN_SNAPS,
    onLaid: verdicts(session, samples),
    windows,
  }).toEqual({ snaps: true, onLaid: [true], windows: QUIET_WINDOWS });
}, 240_000);

it("checks a crossover dropped beside a crossover just laid into a user's double oval against what it laid without allocating, with inlining off, across the drops it snaps to", async () => {
  const { editor, backend, session, points } = await crossoverJustLaid();
  const samples = sampled(editor, backend, session, points, { insertion: true, onLaid: true });

  const windows = windowsPerSnapChange(session, samples);

  expect({
    snaps: samples.length >= MIN_SNAPS,
    onLaid: verdicts(session, samples),
    windows,
  }).toEqual({ snaps: true, onLaid: [true], windows: QUIET_WINDOWS });
}, 240_000);

it("finds a crossover held free over a user's double oval blocked by the oval, not by the crossover just laid, without allocating, with inlining off, across the snaps it moves through", async () => {
  const { editor, backend, session, points } = await crossoverJustLaid();
  const samples = sampled(editor, backend, session, points, { insertion: false, onLaid: false });

  const windows = windowsPerSnapChange(session, samples);

  expect({
    snaps: samples.length >= MIN_SNAPS,
    onLaid: verdicts(session, samples),
    windows,
  }).toEqual({ snaps: true, onLaid: [false], windows: QUIET_WINDOWS });
}, 240_000);
