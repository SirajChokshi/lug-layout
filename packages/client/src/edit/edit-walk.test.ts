import { appendFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  differences,
  layoutIdle,
  randomWalk,
  shrunkWalk,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./edit-walk/core.test-support.ts";
import { LAYER_WALK } from "./edit-walk/layers.test-support.ts";
import { LIBRARY_WALK } from "./edit-walk/library.test-support.ts";
import { MODEL_WALK } from "./edit-walk/models.test-support.ts";
import { NOTE_WALK } from "./edit-walk/notes.test-support.ts";
import { RUSH_WALK } from "./edit-walk/rush.test-support.ts";
import { TABLE_WALK } from "./edit-walk/tables.test-support.ts";
import { TRACK_WALK } from "./edit-walk/track.test-support.ts";
import { TRAIN_WALK } from "./edit-walk/trains.test-support.ts";
import { VERSION_WALK } from "./edit-walk/versions.test-support.ts";

const FACTS_FAMILY: WalkFamily = {
  ...MODEL_WALK,
  name: "facts",
  weight: 0,
  broken: async (session: WalkSession) => {
    const editor = session.editor as any;
    const facts = editor.facts;
    const held = () =>
      `${[...facts.unsupportedIds].toSorted().join()}|${[...facts.heldByUnheldIds].toSorted().join()}`;
    const said = (model: any) => `${model.facts.join(",")}|${Array.from(model.meetings).join(",")}`;
    const before = new Map<any, string>();
    const heldBefore = held();
    for (const model of editor.placed.models()) {
      before.set(model, said(model));
      facts.dirty.add(model);
      facts.meetingsCurrent.delete(model);
    }
    const out: any[] = [];
    facts.flush(out);
    for (let turn = 0; turn < 1_000 && (facts.owes || editor.layoutLink.waiting); turn++) {
      await layoutIdle(session.editor);
      if (facts.owes) facts.flush(out);
    }
    await layoutIdle(session.editor);
    const rows: string[] = [];
    for (const [m, was] of before) {
      if (said(m) === was) continue;
      rows.push(
        `${m.placeable.label} at ${m.handle.x},${m.handle.z},${m.handle.yPlates} r${m.handle.rot} id ${m.id}: ${was} -> ${said(m)}`,
      );
    }
    if (heldBefore !== held()) rows.push(`held ${heldBefore} -> ${held()}`);
    return rows.length === 0 ? null : rows.join("\n");
  },
} as any;
const EVERY_FAMILY: ReadonlyArray<WalkFamily> = [
  MODEL_WALK,
  TRACK_WALK,
  TRAIN_WALK,
  NOTE_WALK,
  TABLE_WALK,
  LAYER_WALK,
  LIBRARY_WALK,
  VERSION_WALK,
  FACTS_FAMILY,
  RUSH_WALK,
];
const FAMILIES =
  process.env["EDIT_WALK_FAMILIES"]?.split(",").map((name) => {
    const named = EVERY_FAMILY.find((family) => family.name === name);
    if (!named) throw new Error(`EDIT_WALK_FAMILIES names ${name}, which isn't a kind of edit`);
    return named;
  }) ?? EVERY_FAMILY;
const SEEDS = (process.env["EDIT_WALK_SEEDS"] ?? "10")
  .split(",")
  .map((seed) => Number.parseInt(seed, 10));
const STEPS = Number.parseInt(process.env["EDIT_WALK_STEPS"] ?? "90", 10);
const SHRINKS = process.env["EDIT_WALK_SHRINK"] === "1";
const REPORT = process.env["EDIT_WALK_REPORT"];
const TIMEOUT_MS = 3_600_000;

function stepsByOp(steps: ReadonlyArray<WalkStep>): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const { op } of steps) counts[op] = (counts[op] ?? 0) + 1;
  return counts;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(SEEDS)(
  "walk %i: undo gives back each earlier layout, redo each later one, and saving and reopening changes nothing",
  async (seed) => {
    const started = performance.now();
    const walk = await randomWalk(FAMILIES, seed, STEPS);
    const { failure } = walk;
    if (REPORT) {
      appendFileSync(
        REPORT,
        `${JSON.stringify({
          seed,
          steps: walk.steps.length,
          seconds: Math.round((performance.now() - started) / 100) / 10,
          recorded: walk.recorded,
          undone: walk.undone,
          redone: walk.redone,
          reopened: walk.reopened,
          edits: walk.edits,
          stepped: stepsByOp(walk.steps),
          broke: failure?.rule ?? null,
        })}\n`,
      );
    }
    if (failure === null) return;
    const upTo = walk.steps.slice(0, failure.step + 1);
    const shown = SHRINKS ? await shrunkWalk(FAMILIES, upTo, failure.rule) : upTo;
    expect.fail(
      [
        `walk ${seed} broke "${failure.rule}" at step ${failure.step}: ${JSON.stringify(failure.did)}`,
        differences(failure.expected, failure.actual),
        SHRINKS
          ? `shortest walk that breaks it (${shown.length} steps):`
          : `the walk, which EDIT_WALK_FAMILIES=${FAMILIES.map(({ name }) => name).join(",")} EDIT_WALK_SEEDS=${seed} EDIT_WALK_STEPS=${upTo.length} EDIT_WALK_SHRINK=1 cuts down to the steps that matter:`,
        ...shown.map((step) => `  ${JSON.stringify(step)}`),
      ].join("\n"),
    );
  },
  TIMEOUT_MS,
);
