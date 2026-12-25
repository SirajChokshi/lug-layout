import { appendFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  differences,
  randomWalk,
  shrunkWalk,
  type WalkFamily,
  type WalkStep,
} from "./edit-walk/core.test-support.ts";
import { LAYER_WALK } from "./edit-walk/layers.test-support.ts";
import { LIBRARY_WALK } from "./edit-walk/library.test-support.ts";
import { MODEL_WALK } from "./edit-walk/models.test-support.ts";
import { NOTE_WALK } from "./edit-walk/notes.test-support.ts";
import { TABLE_WALK } from "./edit-walk/tables.test-support.ts";
import { TRACK_WALK } from "./edit-walk/track.test-support.ts";
import { TRAIN_WALK } from "./edit-walk/trains.test-support.ts";

const EVERY_FAMILY: ReadonlyArray<WalkFamily> = [
  MODEL_WALK,
  TRACK_WALK,
  TRAIN_WALK,
  NOTE_WALK,
  TABLE_WALK,
  LAYER_WALK,
  LIBRARY_WALK,
];
const NAMED = process.env["EDIT_WALK_FAMILIES"]?.split(",");
const FAMILIES = NAMED
  ? EVERY_FAMILY.filter((family) => NAMED.includes(family.name))
  : EVERY_FAMILY;
const SEEDS = (process.env["EDIT_WALK_SEEDS"] ?? "1")
  .split(",")
  .map((seed) => Number.parseInt(seed, 10));
const STEPS = Number.parseInt(process.env["EDIT_WALK_STEPS"] ?? "60", 10);
const REPORT = process.env["EDIT_WALK_REPORT"];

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
    const shrunk =
      process.env["EDIT_WALK_SHRINK"] === "0"
        ? upTo
        : await shrunkWalk(FAMILIES, upTo, failure.rule);
    expect.fail(
      [
        `walk ${seed} broke "${failure.rule}" at step ${failure.step}: ${JSON.stringify(failure.did)}`,
        differences(failure.expected, failure.actual),
        `shortest walk that breaks it (${shrunk.length} steps):`,
        ...shrunk.map((step) => `  ${JSON.stringify(step)}`),
      ].join("\n"),
    );
  },
  3_600_000,
);
