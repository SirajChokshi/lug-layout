import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { WHOLE, walkAnswers, type WalkAnswers } from "./placement-walk-parity.test-support.ts";

const RECORDED = new URL(
  "../../../test-fixtures/placement-walk/typescript-walk-answers.json.gz",
  import.meta.url,
);
const PARITY_TIMEOUT_MS = 600_000;
const FLUSHED_WALKS = 4;

interface Window {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly radiusLdu: number;
  readonly firstTurn: number;
}

interface Walk {
  readonly window: Window;
  readonly steps: ReadonlyArray<readonly [number, string, ReadonlyArray<unknown>]>;
}

const ACCEPTED = 0;
const X = 1;
const Z = 2;
const Y_PLATES = 3;
const VOTES = 5;
const FOOTING = 7;
const FLUSH_WORDS = new Set([X, Z, FOOTING, FOOTING + 1]);

function walkOf(entry: unknown): Walk {
  if (!Array.isArray(entry)) throw new Error("a walk is an array");
  return { window: entry[1] as Window, steps: entry[7] };
}

function unmatedOnTable(choice: ReadonlyArray<unknown>): boolean {
  return choice[ACCEPTED] === true && choice[VOTES] === 0;
}

function flushedBeside(window: Window, now: ReadonlyArray<unknown>, was: ReadonlyArray<unknown>) {
  const x = Number(now[X]);
  const z = Number(now[Z]);
  return (
    window.radiusLdu > 0 &&
    window.firstTurn === 0 &&
    was[X] === window.x &&
    was[Z] === window.z &&
    unmatedOnTable(was) &&
    was[FOOTING] === "table" &&
    unmatedOnTable(now) &&
    now[FOOTING] === "table" &&
    now[Y_PLATES] === window.yPlates &&
    (x - window.x) ** 2 + (z - window.z) ** 2 <= window.radiusLdu ** 2 &&
    now.every((word, k) => FLUSH_WORDS.has(k) || word === was[k])
  );
}

function withoutFlush(
  recorded: ReadonlyArray<WalkAnswers>,
  answered: ReadonlyArray<WalkAnswers>,
): {
  readonly flushed: number;
  readonly unflush: ReadonlyArray<string>;
  readonly answers: WalkAnswers[];
} {
  let flushed = 0;
  const unflush: string[] = [];
  const answers = answered.map((scene, s) => ({
    scene: scene.scene,
    walks: scene.walks.map((entry, w) => {
      const was = walkOf(recorded[s]?.walks[w]);
      const now = walkOf(entry);
      const last = now.steps.length - 1;
      const step = now.steps[last];
      const before = was.steps[last];
      if (!step || !before || step[1] !== "settled") return entry;
      if (JSON.stringify(step[2]) === JSON.stringify(before[2])) return entry;
      if (!flushedBeside(now.window, step[2], before[2])) return entry;
      flushed++;
      if (scene.flush?.[w] !== true) unflush.push(`${scene.scene} walk ${w}`);
      const steps = now.steps.map((kept, k) => (k === last ? [kept[0], kept[1], before[2]] : kept));
      return (entry as unknown[]).map((field, k) => (k === 7 ? steps : field));
    }),
  }));
  return { flushed, unflush, answers };
}

it(
  "walks every aim of the parity scenes (the naming test's world, real Technic pins, road plates, a user's sidings on laid track and users' own files, held turn, turn probe and every turn, moving and withdrawn, whole and a few pauses at a time, with a model placed between steps) as the TypeScript walk recorded on main, aim, advance and answer alike, except that an unmated model left on the table at the cursor may settle flush beside a neighbour within reach",
  async () => {
    const recorded = JSON.parse(
      gunzipSync(await readFile(RECORDED)).toString("utf8"),
    ) as WalkAnswers[];
    const answers = await walkAnswers((search, ticket, budget) =>
      search.step(ticket, budget === WHOLE ? Number.POSITIVE_INFINITY : budget),
    );
    const { flushed, unflush, answers: matched } = withoutFlush(recorded, answers);
    expect(matched).toEqual(recorded);
    expect(unflush).toEqual([]);
    expect(flushed).toBe(FLUSHED_WALKS);
  },
  PARITY_TIMEOUT_MS,
);
