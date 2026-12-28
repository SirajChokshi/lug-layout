import {
  HOVER_FOLLOW,
  HOVER_REPLY,
  LAYOUT_ASK,
  LAYOUT_BATCH,
  type LayoutAskOp,
  type LayoutReply,
} from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type HoverReply = Extract<LayoutReply, { kind: "hovered" }>;

function decoded(reply: HoverReply, request: Float64Array) {
  const words = reply.words;
  const answers: Array<{ op: LayoutAskOp; args: number[]; answer: number[] }> = [];
  let at: number = HOVER_REPLY.header;
  for (let a = 0; a < (words[HOVER_REPLY.answers] ?? 0); a++) {
    const op = (words[at] ?? 0) as LayoutAskOp;
    const shared = words[at + 1] ?? 0;
    const tail = words[at + 2] ?? 0;
    at += 3;
    const args = [
      ...Array.from(request.subarray(0, shared)),
      ...Array.from(words.subarray(at, at + tail)),
    ];
    at += tail;
    const count = words[at] ?? 0;
    at++;
    answers.push({ op, args, answer: Array.from(words.subarray(at, at + count)) });
    at += count;
  }
  return answers;
}

function message(error: unknown): unknown {
  if (error === null) return null;
  return error instanceof Error ? error.message : String(error);
}

function injected(error: unknown): boolean {
  return (
    error instanceof Error && /^(initial|follow) hover question \d+ failed$/u.test(error.message)
  );
}

async function tolerate(action: () => void | Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (!injected(error)) throw error;
  }
}

it.each([
  {
    name: "a placement check",
    initial: [LAYOUT_ASK.evaluate, LAYOUT_ASK.holeProposals],
    follow: [LAYOUT_ASK.aim],
  },
  {
    name: "the aim",
    initial: [LAYOUT_ASK.aim],
    follow: [LAYOUT_ASK.evaluate, LAYOUT_ASK.restingOn],
  },
] as const)(
  "keeps each initial and follow-up hover answer separate when $name fails",
  async ({ initial, follow }) => {
    const wires: Wire[] = [];
    const { editor, backend, container } = await editorOn(wires);
    const importing = editor.importModelFile({
      name: "my-two-stacked-bricks.ldr",
      bytes: new TextEncoder().encode(
        [
          "0 My two stacked bricks",
          "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
          "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
          "",
        ].join("\n"),
      ),
    });
    const imported = { done: false };
    void importing.then(() => {
      imported.done = true;
    });
    while (!imported.done) await settle(wires);
    expect(await importing).toBe(true);
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error("the model didn't import");
    const picked = { done: false };
    void chosen(editor, item).then(() => {
      picked.done = true;
    });
    while (!picked.done) await settle(wires);
    const wire = wires[0];
    const session = wire?.session;
    if (!wire || !session) throw new Error("no layout worker");
    const link = container.get(LAYOUT_LINK);

    const later: Array<() => void> = [];
    session.scheduleLater((run) => later.push(run));
    let phase: "initial" | "follow" | "none" = "initial";
    const failing = (): ReadonlyArray<number> =>
      phase === "initial" ? initial : phase === "follow" ? follow : [];
    const failure = (op: number) => `${phase} hover question ${op} failed`;

    const original = session["answerAsk"];
    Object.defineProperty(session, "answerAsk", {
      configurable: true,
      value: () => {
        original();
        const op = session["askOp"];
        if (session["collected"] && failing().includes(op)) throw new Error(failure(op));
      },
    });

    const listeners = link["listeners"];
    for (let k = 0; k < listeners.length; k++) {
      const listener = listeners[k];
      if (listener)
        listeners[k] = () => {
          try {
            listener();
          } catch (error) {
            if (!injected(error)) throw error;
          }
        };
    }

    backend.aim(200, 120);
    await tolerate(() => editor.pointerMove(0, 0));
    await tolerate(() => settle(wires));

    let request = new Float64Array(0);
    for (const sent of wire.sent) {
      if (sent.kind !== "batch") continue;
      for (let at = 0; at < sent.count;) {
        const asking = sent.words[at] === LAYOUT_BATCH.ask;
        const head = asking ? 4 : 3;
        const count = sent.words[at + head - 1] ?? 0;
        if (asking && sent.words[at + 1] === LAYOUT_ASK.hover && request.length === 0)
          request = sent.words.slice(at + head, at + head + count);
        at += head + count;
      }
    }
    expect(request.length).toBeGreaterThan(0);

    const verify = (followUp: number) => {
      const reply = wire.received.find(
        (r): r is HoverReply => r.kind === "hovered" && r.words[HOVER_REPLY.followUp] === followUp,
      );
      if (!reply) throw new Error("no hover reply");
      const answers = decoded(reply, request);
      expect(answers.length).toBeGreaterThan(1);
      const actual = answers.map(({ op, args }) => {
        const key = Float64Array.from(args);
        const candidates =
          op === LAYOUT_ASK.aim
            ? link["hoverAimStore"].slice(0, link["hoverAimCount"]).filter((aim) => {
                const stored = link["hoverArena"].subarray(aim.argsAt, aim.argsAt + aim.argCount);
                return stored.length === key.length && stored.every((value, k) => value === key[k]);
              })
            : [];
        if (op === LAYOUT_ASK.aim) {
          const aim = candidates[0];
          if (!aim) return { op, missing: true };
          return {
            op,
            error: message(aim.error),
            answer: Array.from(
              link["hoverArena"].subarray(aim.answerAt, aim.answerAt + aim.answerCount),
            ),
          };
        }
        const store = link["answers"];
        const slot = store["slots"].find(
          (s) =>
            s.kept &&
            s.op === op &&
            s.keyCount === key.length &&
            key.every((value, k) => store.words[s.keyAt + k] === value),
        );
        if (!slot) return { op, missing: true };
        return {
          op,
          error: message(slot.error),
          answer: Array.from(store.words.subarray(slot.answerAt, slot.answerAt + slot.answerCount)),
        };
      });
      const expected = answers.map(({ op, answer }) => ({
        op,
        error: failing().includes(op) ? failure(op) : null,
        answer,
      }));
      expect(actual).toEqual(expected);
      for (const op of failing()) expect(answers.some((a) => a.op === op)).toBe(true);
      expect(answers.some((a) => !failing().includes(a.op))).toBe(true);
      return answers;
    };

    const first = verify(HOVER_FOLLOW.later);
    expect(first[0]?.args).toEqual(Array.from(request.subarray(0, 16)));
    expect(later.length).toBe(1);

    phase = "follow";
    for (const slot of link["answers"]["slots"]) slot.answered = false;
    session["hoverCache"].clear();
    for (const run of later.splice(0)) await tolerate(run);
    await tolerate(() => settle(wires));
    const second = verify(HOVER_FOLLOW.now);
    const expectedAim = Array.from(request.subarray(0, 16));
    expectedAim[9] = 4;
    expectedAim[11] = 1;
    expectedAim[14] = request[20] ?? 0;
    expect(second[0]?.op).toBe(LAYOUT_ASK.aim);
    expect(second[0]?.args).toEqual(expectedAim);
    expect(second[0]?.answer[0]).toBe(1);

    phase = "none";
    const before = wire.received.length;
    backend.aim(400, 240);
    editor.pointerMove(10, 10);
    await settle(wires);
    for (const run of later.splice(0)) run();
    await settle(wires);
    const recovered = wire.received
      .slice(before)
      .filter((r): r is HoverReply => r.kind === "hovered");
    expect(recovered.length).toBeGreaterThan(0);
    const aims = link["hoverAimStore"].slice(0, link["hoverAimCount"]);
    expect(aims.length).toBeGreaterThan(0);
    expect(aims.filter((aim) => aim.error !== null)).toEqual([]);
    expect(editor.snapshot().hover).not.toBeNull();
  },
  120_000,
);
