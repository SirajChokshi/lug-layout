import { LAYOUT_ASK, LAYOUT_BATCH, LAYOUT_EDIT, type LayoutReply } from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { seeded } from "../edit/stroke-corpus.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const STATION = "omr:2150-1";
const BASEPLATE_LDU = 640;
const STUD_LDU = 20;
const ASK_HEAD = 4;
const EDIT_HEAD = 3;
const MESSAGES = 60;
const MOST_ENTRIES = 24;
const CHECKS = 20;
const NO_BODY = 9_999_999;
const HELD_ASKS: ReadonlySet<number> = new Set([
  LAYOUT_ASK.check,
  LAYOUT_ASK.evaluate,
  LAYOUT_ASK.restingOn,
  LAYOUT_ASK.matedPartners,
  LAYOUT_ASK.partnersReaching,
  LAYOUT_ASK.standsOnTable,
  LAYOUT_ASK.roadOverlap,
]);
const UNREPEATABLE: ReadonlySet<number> = new Set([
  LAYOUT_ASK.aim,
  LAYOUT_ASK.hover,
  LAYOUT_ASK.trackEngine,
  LAYOUT_ASK.modelTrack,
]);

interface Entry {
  readonly asks: boolean;
  readonly op: number;
  readonly words: Float64Array;
}

type Opened = Awaited<ReturnType<typeof editorOn>>;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function put(
  { editor, backend }: Opened,
  wires: Wire[],
  item: string,
  spots: ReadonlyArray<readonly [number, number]>,
): Promise<void> {
  editor.chooseItem(item);
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  for (const [x, z] of spots) {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  editor.chooseItem(null);
  await settle(wires);
}

async function town(wires: Wire[]): Promise<Opened> {
  const opened = await editorOn(wires);
  const { editor, backend } = opened;
  await put(
    opened,
    wires,
    BASEPLATE,
    [0, 1, 2, 3, 4, 5].map((k) => [(k % 3) * BASEPLATE_LDU, Math.floor(k / 3) * BASEPLATE_LDU]),
  );
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, -1200);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, -1200);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  await put(opened, wires, STATION, [
    [BASEPLATE_LDU, BASEPLATE_LDU],
    [0, -600],
  ]);
  return opened;
}

function entriesOf(wire: Wire): Entry[] {
  const entries: Entry[] = [];
  for (const request of wire.sent) {
    if (request.kind !== "batch") continue;
    const { words, count } = request;
    for (let at = 0; at < count;) {
      const asks = words[at] === LAYOUT_BATCH.ask;
      const head = asks ? ASK_HEAD : EDIT_HEAD;
      const end = at + head + (words[at + head - 1] ?? 0);
      entries.push({
        asks,
        op: words[at + 1] ?? 0,
        words: words.slice(at, end),
      });
      at = end;
    }
  }
  return entries;
}

async function heldQuestions(opened: Opened, wires: Wire[], wire: Wire) {
  const { editor } = opened;
  const models = Array.from(editor["placed"].models(), ({ handle }) => handle);
  for (const chosen of [models, models.slice(0, 4), models.slice(3)]) {
    editor.selectPlacements(chosen);
    await settle(wires);
    for (const act of [
      () => editor.moveSelectionBy(STUD_LDU, 0, 0),
      () => editor.rotate(0),
      () => editor.moveSelectionBy(0, -30 * STUD_LDU, 0),
    ]) {
      const depth = editor.snapshot().history.undoDepth;
      act();
      await settle(wires);
      if (editor.snapshot().history.undoDepth > depth) editor.undo(0);
      await settle(wires);
    }
  }
  const entries = entriesOf(wire);
  const asked = entries.filter(({ asks, op }) => asks && !UNREPEATABLE.has(op));
  const added = new Map<number, Entry>();
  for (const entry of entries) {
    if (entry.asks) continue;
    const placement = entry.words[EDIT_HEAD] ?? 0;
    if (entry.op === LAYOUT_EDIT.add) added.set(placement, entry);
    else if (entry.op === LAYOUT_EDIT.remove) added.delete(placement);
  }
  return { asked, added: Array.from(added.values()) };
}

function sent(wire: Wire, entries: ReadonlyArray<Entry>): unknown[] {
  const words = new Float64Array(entries.reduce((sum, entry) => sum + entry.words.length, 0));
  let at = 0;
  for (const entry of entries) {
    words.set(entry.words, at);
    at += entry.words.length;
  }
  wire.received.length = 0;
  wire.session?.handle({ kind: "batch", words, count: words.length });
  return wire.received.flatMap((reply: LayoutReply) =>
    reply.kind === "answer"
      ? [
          [
            reply.op,
            Array.from(reply.answer).slice(0, reply.answerCount),
            reply.error === null ? null : String(reply.error),
          ],
        ]
      : [],
  );
}

function answered(answer: unknown): boolean {
  return (answer as ReadonlyArray<unknown>)[2] === null;
}

function holding(entry: Entry, models: ReadonlyArray<number>, laid: ReadonlyArray<number>): Entry {
  const from = entry.words;
  const laidAt = ASK_HEAD + 1 + (from[ASK_HEAD] ?? 0);
  const rest = from.subarray(laidAt + 1 + (from[laidAt] ?? 0));
  const count = 2 + models.length + laid.length + rest.length;
  const words = Float64Array.from([
    LAYOUT_BATCH.ask,
    entry.op,
    0,
    count,
    models.length,
    ...models,
    laid.length,
    ...laid,
    ...rest,
  ]);
  return { ...entry, words };
}

function withoutBody(entry: Entry): Entry {
  const words = entry.words.slice();
  const laidAt = ASK_HEAD + 1 + (words[ASK_HEAD] ?? 0);
  words[laidAt + 1 + (words[laidAt] ?? 0)] = NO_BODY;
  return { ...entry, words };
}

it("answers the questions of one message, each with its own models held out, as it answers them one message each, through failing questions and edits between them", async () => {
  const wires: Wire[] = [];
  const opened = await town(wires);
  const [wire] = wires;
  if (!wire?.session) throw new Error("no layout worker started");
  const { asked: recorded, added } = await heldQuestions(opened, wires, wire);
  const asked = recorded.filter((entry) => sent(wire, [entry]).every(answered));
  const checks = asked.filter(({ op }) => op === LAYOUT_ASK.check);
  const placements = added.map(({ words }) => words[EDIT_HEAD] ?? 0);
  const pieces = opened.editor.dump().laidTrack.map((_, piece) => piece);
  const random = seeded(7);
  const pick = <T>(from: ReadonlyArray<T>): T => {
    const one = from[Math.floor(random() * from.length)];
    if (one === undefined) throw new Error("nothing to pick from");
    return one;
  };
  const apart: unknown[] = [];
  const together: unknown[] = [];
  let failed = 0;
  let edits = 0;
  for (let message = 0; message < MESSAGES; message++) {
    const entries: Entry[] = [];
    const count = 2 + Math.floor(random() * MOST_ENTRIES);
    const held = [0.9, 0.4].map((share) => [
      placements.filter(() => random() < share),
      pieces.filter(() => random() < share / 2),
    ]);
    while (entries.length < count) {
      const [models = [], laid = []] = held[random() < 0.75 ? 0 : 1] ?? [];
      for (let k = Math.floor(random() * 6); k >= 0; k--) {
        const question = pick(asked);
        entries.push(HELD_ASKS.has(question.op) ? holding(question, models, laid) : question);
      }
      if (random() < 0.3) entries.push(holding(withoutBody(pick(checks)), models, laid));
      if (random() < 0.3) {
        const add = pick(added);
        const placement = add.words[EDIT_HEAD] ?? 0;
        entries.push(
          {
            asks: false,
            op: LAYOUT_EDIT.remove,
            words: Float64Array.of(LAYOUT_BATCH.edit, LAYOUT_EDIT.remove, 1, placement),
          },
          pick(asked),
          add,
        );
        edits++;
      }
    }
    for (const entry of entries) sent(wire, [entry]);
    const alone = entries.flatMap((entry) => sent(wire, [entry]));
    failed += alone.filter((answer) => !answered(answer)).length;
    apart.push(alone);
    together.push(sent(wire, entries));
  }

  expect(together).toEqual(apart);
  expect({
    failed: failed > MESSAGES / 4,
    edits: edits > MESSAGES / 4,
    answered: apart.flat().length > 10 * MESSAGES,
  }).toEqual({ failed: true, edits: true, answered: true });
}, 240_000);

it("takes the held models out of the rest index once for all questions of a message, and puts them back after a question that fails and at the end", async () => {
  const wires: Wire[] = [];
  const opened = await town(wires);
  const [wire] = wires;
  if (!wire?.session) throw new Error("no layout worker started");
  const { asked, added } = await heldQuestions(opened, wires, wire);
  const placements = added.map(({ words }) => words[EDIT_HEAD] ?? 0);
  const checks = asked
    .filter(({ op }) => op === LAYOUT_ASK.check)
    .slice(0, CHECKS)
    .map((entry) => holding(entry, placements, []));
  const [first] = checks;
  if (!first) throw new Error("the moves asked no check");
  const search = wire.session["search"];
  const removals = vi.spyOn(search["kernel"], "restRemove");
  const insertions = vi.spyOn(search["kernel"], "restInsert");
  const counted = (entries: ReadonlyArray<Entry>) => {
    removals.mockClear();
    insertions.mockClear();
    const answers = sent(wire, entries);
    return {
      questions: answers.length,
      failed: answers.filter((answer) => !answered(answer)).length,
      out: removals.mock.calls.length,
      back: insertions.mock.calls.length,
      withheld: search["withheld"].size,
    };
  };
  const models = placements.length;

  expect({
    models,
    whole: counted(checks),
    broken: counted([...checks, withoutBody(first), ...checks]),
    alone: counted(checks.slice(0, 1)),
  }).toEqual({
    models: 8,
    whole: { questions: CHECKS, failed: 0, out: models, back: models, withheld: 0 },
    broken: {
      questions: 2 * CHECKS + 1,
      failed: 1,
      out: 2 * models,
      back: 2 * models,
      withheld: 0,
    },
    alone: { questions: 1, failed: 0, out: models, back: models, withheld: 0 },
  });
}, 240_000);

it("says once that the layout engine stopped when it stops while models are held out", async () => {
  const wires: Wire[] = [];
  const opened = await town(wires);
  const [wire] = wires;
  if (!wire?.session) throw new Error("no layout worker started");
  const { asked, added } = await heldQuestions(opened, wires, wire);
  const placements = added.map(({ words }) => words[EDIT_HEAD] ?? 0);
  const checks = asked
    .filter(({ op }) => op === LAYOUT_ASK.check)
    .slice(0, CHECKS)
    .map((entry) => holding(entry, placements, []));
  const kernel = wire.session["search"]["kernel"];
  const stops = (): never => {
    vi.spyOn(kernel, "answers").mockReturnValue(false);
    vi.spyOn(kernel, "restInsert").mockImplementation(() => {
      throw new Error("unreachable");
    });
    throw new Error("unreachable");
  };
  vi.spyOn(wire.session["search"], "check").mockImplementationOnce(stops);
  sent(wire, checks);
  const first = wire.received.flatMap((reply) => (reply.kind === "failed" ? [reply.reason] : []));
  sent(wire, checks);

  expect({ first, later: wire.received.map(({ kind }) => kind) }).toEqual({
    first: ["the layout engine stopped"],
    later: [],
  });
}, 240_000);
