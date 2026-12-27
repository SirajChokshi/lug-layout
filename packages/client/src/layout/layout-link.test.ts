import {
  HOVER_FOLLOW,
  LAID_TRACK_OWNER,
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  LAYOUT_PROTOCOL,
  LayoutWords,
  type KernelZetaPose,
  type LayoutAskOp,
  type LayoutReply,
  type LayoutRequest,
  type NetworkEndRef,
} from "@brr/domain";
import {
  LAYOUT_RPC_PROTOCOL,
  RpcEndpoint,
  loopbackPorts,
  type LayoutWorkerStart,
  type RpcPort,
} from "@brr/rpc";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { LAID_TRACK, LAYOUT_LINK, LAYOUT_MODULE, LAYOUT_ROADS } from "../tokens.ts";
import { isLayoutPending, LAYOUT_PENDING, type LayoutLink } from "./layout-link.ts";
import {
  layoutEngine,
  layoutKernelForTests,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "./layout-module.test-support.ts";
import type { ILaidTrack } from "./layout-track-network.ts";

const AT_ORIGIN: KernelZetaPose = { position: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], heading: 0 };
const TURNED_AWAY: KernelZetaPose = { position: [16n, 0n, 0n, 0n, 3n, 0n, 0n, 0n], heading: 9 };
const STRAIGHT_STUDS = 1;
const TALL_LDU = 640;
const LONG_QUESTION_ENDS = 120;
const LONG_ANSWER_WORDS = 1024;
const RESTART_TRIES = 100;
const FULL_STACK = "Maximum call stack size exceeded";
const TABLE_BOUNDS = Float64Array.of(0, 640, 0, 640, 0, 640, 0, 640, 320);
const CHAINED_QUESTIONS = 700;
const MORE_ROAD_VIEWS_THAN_KEPT = 12;
const NO_TRACK_PIECES = { frames: [], maxStepLdu: 1, minLengthLdu: 1, basisX: [], basisZ: [] };
const QUESTIONS_AT_ONCE = 5000;
const JOBS_IN_TURN = 20;
const TURNS_EACH = 6;
const HOVERED_SPOT = 7;
const HOVERED_AT = 2;
const SPOTS_HOVERED = 200;
const HOVER_SWEEPS = 20;
const NO_DRIVE = { until: () => undefined };
const passMessages = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
const until = async (done: () => boolean): Promise<void> => {
  while (!done()) await passMessages();
};
function asksIn(words: Float64Array, count: number) {
  const asks: Array<{
    op: LayoutAskOp;
    generation: number;
    args: Float64Array;
    argCount: number;
  }> = [];
  for (let at = 0; at < count;) {
    const asking = words[at] === LAYOUT_BATCH.ask;
    const head = asking ? 4 : 3;
    const argCount = words[at + head - 1] ?? 0;
    if (asking) {
      asks.push({
        op: (words[at + 1] ?? 0) as LayoutAskOp,
        generation: words[at + 2] ?? 0,
        args: words.slice(at + head, at + head + argCount),
        argCount,
      });
    }
    at += head + argCount;
  }
  return asks;
}

function longAnswerWorker(
  [main, worker]: readonly [RpcPort, RpcPort] = loopbackPorts(),
  asked: (questions: number, asks: ReturnType<typeof asksIn>) => void = () => undefined,
  answers = true,
  answerWords = LONG_ANSWER_WORDS,
): RpcPort {
  const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
    worker,
    LAYOUT_RPC_PROTOCOL,
  );
  const answer = new Float64Array(answerWords).fill(1);
  host.listen((request) => {
    if (request.kind === "start") {
      host.post({ kind: "ready", protocol: LAYOUT_PROTOCOL, plugins: [], kinds: {}, lattices: {} });
    } else if (request.kind === "batch" && answers) {
      const asks = asksIn(request.words, request.count);
      asked(asks.length, asks);
      for (const ask of asks) {
        host.post({
          kind: "answer",
          ...ask,
          answer,
          answerCount: answerWords,
          firstShape: 0,
          shapes: null,
          error: null,
        });
      }
    }
  });
  return main;
}

it("asks the layout module across a real message channel: the first ask waits for the reply, the same ask then reads the module's own answer, and asking it again posts nothing", async () => {
  const posted = { count: 0 };
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts(posted));
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker.start,
      layoutDrive: worker.drive,
    }),
  );
  const status = await container.get(LAYOUT_MODULE).install();
  const laid = container.get(LAID_TRACK);
  const ask = () => laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, STRAIGHT_STUDS);
  let waited = false;
  try {
    ask();
  } catch (error) {
    waited = isLayoutPending(error);
  }
  await container.get(LAYOUT_LINK).idle();
  const answered = ask();
  const before = posted.count;
  const again = ask();
  const kernel = await layoutKernelForTests();
  const expected = kernel.trackFitMiss(AT_ORIGIN, TURNED_AWAY, STRAIGHT_STUDS);

  expect({
    state: status.state,
    waited,
    answered,
    again,
    postedAgain: posted.count - before,
  }).toEqual({
    state: "loaded",
    waited: true,
    answered: expected,
    again: expected,
    postedAgain: 0,
  });
});

it("keeps a question it has never been asked, and its answer, both longer than any it started with, without constructing a typed array once it has kept one as long", async () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () => longAnswerWorker(),
      layoutDrive: NO_DRIVE,
    }),
  );
  const status = await container.get(LAYOUT_MODULE).install();
  const laid = container.get(LAID_TRACK);
  const ends = (first: number): ReadonlyArray<NetworkEndRef> =>
    Array.from({ length: LONG_QUESTION_ENDS }, (_, k) => ({
      owner: LAID_TRACK_OWNER,
      piece: first + k,
      end: 0,
    }));
  laid.refs(ends(0));
  const unasked = ends(LONG_QUESTION_ENDS);
  const constructed = await typedArraysConstructedDuring(() => void laid.refs(unasked));

  expect({ state: status.state, constructed }).toEqual({ state: "loaded", constructed: 0 });
});

it("asks each question once when every one needs all the answers before it, however long those answers are", async () => {
  let asked = 0;
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () =>
        longAnswerWorker(messageChannelPorts({ count: 0 }), (questions) => {
          asked += questions;
        }),
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const laid = container.get(LAID_TRACK);
  const link = container.get(LAYOUT_LINK);
  const answered = (): number => {
    let k = 0;
    try {
      while (k < CHAINED_QUESTIONS) {
        laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, k);
        k++;
      }
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
    }
    return k;
  };
  let known = answered();
  for (let k = 0; k <= CHAINED_QUESTIONS && known < CHAINED_QUESTIONS; k++) {
    await link.idle();
    known = answered();
  }

  expect({ known, asked }).toEqual({ known: CHAINED_QUESTIONS, asked: CHAINED_QUESTIONS });
});

it("asks each question once and keeps its answer, however many are open at once and however often they are asked before the answers land", async () => {
  let asked = 0;
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () =>
        longAnswerWorker(messageChannelPorts({ count: 0 }), (questions) => {
          asked += questions;
        }),
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const laid = container.get(LAID_TRACK);
  const unanswered = (): number => {
    let pending = 0;
    for (let k = 0; k < QUESTIONS_AT_ONCE; k++) {
      try {
        laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, k);
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        pending++;
      }
    }
    return pending;
  };
  const open = [unanswered(), unanswered()];
  await container.get(LAYOUT_LINK).idle();

  expect({ open, left: unanswered(), asked }).toEqual({
    open: [QUESTIONS_AT_ONCE, QUESTIONS_AT_ONCE],
    left: 0,
    asked: QUESTIONS_AT_ONCE,
  });
});

it.each([
  { what: "long", answerWords: LONG_ANSWER_WORDS, questionsPerJob: 100 },
  { what: "short", answerWords: 1, questionsPerJob: 1000 },
])(
  "settles work that takes turns though its $what answers together need more room than it starts with, asking no question more than three times",
  async ({ answerWords, questionsPerJob }) => {
    const timesAsked = new Map<string, number>();
    const container = new Container();
    container.load(
      ...mainThreadModules({
        bundleBaseUrl: "unused",
        disclaimer: "unused",
        engine: await layoutEngine(),
        startLayoutWorker: () =>
          longAnswerWorker(
            messageChannelPorts({ count: 0 }),
            (_, asks) => {
              for (const { args } of asks) {
                const question = args.join();
                timesAsked.set(question, (timesAsked.get(question) ?? 0) + 1);
              }
            },
            true,
            answerWords,
          ),
        layoutDrive: NO_DRIVE,
      }),
    );
    await container.get(LAYOUT_MODULE).install();
    const laid = container.get(LAID_TRACK);
    const link = container.get(LAYOUT_LINK);
    const missingIn = (job: number): number => {
      let missing = 0;
      for (let k = 0; k < questionsPerJob; k++) {
        try {
          laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, job * questionsPerJob + k);
        } catch (error) {
          if (!isLayoutPending(error)) throw error;
          missing++;
        }
      }
      return missing;
    };
    let missing = 0;
    for (let turn = 0; turn < TURNS_EACH; turn++) {
      missing = 0;
      for (let job = 0; job < JOBS_IN_TURN; job++) {
        missing += missingIn(job);
        await link.idle();
      }
    }

    expect(missing).toBe(0);
    expect(timesAsked.size).toBe(JOBS_IN_TURN * questionsPerJob);
    expect(Math.max(...timesAsked.values())).toBeLessThanOrEqual(3);
  },
);

it("gives back the room its answers took when another world opens, and answers there", async () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () => longAnswerWorker(messageChannelPorts({ count: 0 })),
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const laid = container.get(LAID_TRACK);
  const link = container.get(LAYOUT_LINK);
  const room = (): number => link["answers"].words.length;
  const unanswered = (): number => {
    let pending = 0;
    for (let k = 0; k < CHAINED_QUESTIONS; k++) {
      try {
        laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, k);
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        pending++;
      }
    }
    return pending;
  };
  const atFirst = room();
  unanswered();
  await link.idle();
  const left = [unanswered()];
  const grown = room() > atFirst;
  link.shrinkAnswers();
  const givenBack = room() === atFirst;
  left.push(unanswered());
  await link.idle();
  left.push(unanswered());

  expect({ grown, givenBack, left }).toEqual({
    grown: true,
    givenBack: true,
    left: [0, CHAINED_QUESTIONS, 0],
  });
});

async function linkHovering(
  answersTo: (args: Float64Array) => ReadonlyArray<number>,
  hovered: (flight: number) => void = () => undefined,
  errorOf: () => unknown = () => null,
) {
  const [main, worker] = messageChannelPorts({ count: 0 });
  const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
    worker,
    LAYOUT_RPC_PROTOCOL,
  );
  const reply = (flight: number, words: ReadonlyArray<number>): void =>
    host.post({
      kind: "hovered",
      generation: flight,
      words: Float64Array.from(words),
      count: words.length,
      firstShape: 0,
      shapes: null,
      error: errorOf(),
    });
  host.listen((request) => {
    if (request.kind === "start") {
      host.post({ kind: "ready", protocol: LAYOUT_PROTOCOL, plugins: [], kinds: {}, lattices: {} });
    } else if (request.kind === "batch") {
      for (const ask of asksIn(request.words, request.count)) {
        if (ask.op !== LAYOUT_ASK.hover) continue;
        reply(ask.generation, answersTo(ask.args));
        hovered(ask.generation);
      }
    }
  });
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () => main,
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  const pointAt = (spot: number): number => {
    const words = link.request();
    words.push(spot);
    return words.count;
  };
  const hover = (spot: number): number => {
    const words = pointAt(spot);
    expect(() => link.hover({ model: -1, volumes: -1, baseTop: 0, flags: 0, turnWalk: 0 })).toThrow(
      "hasn't answered yet",
    );
    link.flush();
    return words;
  };
  return { container, link, reply, pointAt, hover };
}

it("keeps the second half of a hover's answer though thousands of questions were asked since the first", async () => {
  const flights: number[] = [];
  const { container, link, reply, pointAt, hover } = await linkHovering(
    () => [0, 0, HOVER_FOLLOW.later],
    (flight) => flights.push(flight),
  );
  const laid = container.get(LAID_TRACK);
  const shared = hover(HOVERED_SPOT);
  await until(() => flights.length === 1);
  await passMessages();
  for (let k = 0; k < QUESTIONS_AT_ONCE; k++) {
    expect(() => laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, k)).toThrow("hasn't answered yet");
  }
  reply(flights[0] ?? -1, [1, 0, HOVER_FOLLOW.now, LAYOUT_ASK.accepts, shared, 0, 1, 42]);
  await passMessages();

  pointAt(HOVERED_SPOT);
  expect(link.ask(LAYOUT_ASK.accepts).next()).toBe(42);
});

it("reads successful hover answers that replace cached errors and keeps those successful answers through later hovers", async () => {
  const failure = "the layout worker could not answer";
  let state: { error: string | null; value: number } = { error: failure, value: 0 };
  let spot = HOVERED_SPOT;
  const { link, hover, pointAt } = await linkHovering(
    () => [
      2,
      0,
      HOVER_FOLLOW.none,
      ...[LAYOUT_ASK.accepts, LAYOUT_ASK.check].flatMap((op, k) => [
        op,
        0,
        3,
        0,
        0,
        HOVERED_SPOT,
        2,
        state.value + 2 * k,
        state.value + 2 * k + 1,
      ]),
    ],
    () => undefined,
    () => state.error,
  );
  const read = () =>
    [LAYOUT_ASK.accepts, LAYOUT_ASK.check].map((op) => {
      pointAt(HOVERED_SPOT);
      try {
        const answer = link.ask(op);
        return [answer.next(), answer.next()];
      } catch (error) {
        return error;
      }
    });
  const hoverAgain = async (error: string | null, value: number) => {
    state = { error, value };
    spot++;
    hover(spot);
    await link.idle();
  };

  await hoverAgain(failure, 0);
  const failed = read();
  await hoverAgain("the layout worker failed again", 0);
  const failedAgain = read();
  await hoverAgain(null, 42);
  const recovered = read();
  await hoverAgain(null, 84);
  const repeated = read();
  await hoverAgain(failure, 0);
  const afterError = read();

  expect({ failed, failedAgain, recovered, repeated, afterError }).toEqual({
    failed: [failure, failure],
    failedAgain: [failure, failure],
    recovered: [
      [42, 43],
      [44, 45],
    ],
    repeated: [
      [42, 43],
      [44, 45],
    ],
    afterError: [
      [42, 43],
      [44, 45],
    ],
  });
});

it("takes no more room for answers that every hover over the same spots sends again", async () => {
  const answer = Array.from({ length: LONG_ANSWER_WORDS }, () => 1);
  const { link, hover } = await linkHovering((args) => [
    1,
    0,
    HOVER_FOLLOW.none,
    LAYOUT_ASK.accepts,
    0,
    3,
    ...args.subarray(0, 3),
    LONG_ANSWER_WORDS,
    ...answer,
  ]);
  const room = link["answers"].words.length;
  for (let sweep = 0; sweep < HOVER_SWEEPS; sweep++) {
    for (let spot = 0; spot < SPOTS_HOVERED; spot++) {
      hover(spot);
      await link.idle();
    }
  }

  expect(link["answers"].words.length).toBe(room);
});

it("asks a question again when the layout worker is replaced before it answers", async () => {
  const failures: Array<(reason: string) => void> = [];
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () => {
        const replacement = failures.length > 0;
        const port = longAnswerWorker(
          messageChannelPorts({ count: 0 }),
          () => undefined,
          replacement,
        );
        return {
          postMessage: (message, transfer) => port.postMessage(message, transfer),
          addEventListener: (type, listener) => port.addEventListener(type, listener),
          onFailure: (listener) => {
            failures.push(listener);
          },
        };
      },
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const laid = container.get(LAID_TRACK);
  const link = container.get(LAYOUT_LINK);
  const answered = (question: number): boolean => {
    try {
      laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, question);
      return true;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      return false;
    }
  };
  const before = answered(1);
  link.flush();
  failures[0]?.("the layout worker stopped answering");
  const during = answered(2);
  let known = [false, false];
  for (let k = 0; k < RESTART_TRIES && known.includes(false); k++) {
    await link.idle();
    known = [answered(1), answered(2)];
  }

  expect({ before, during, known, state: link.status.state }).toEqual({
    before: false,
    during: false,
    known: [true, true],
    state: "loaded",
  });
});

it.each([
  {
    message: "a held question",
    stackIsFull: false,
    send: (link: LayoutLink) => {
      link.hold();
      expect(() => link.boundsGrow(TABLE_BOUNDS)).toThrow(LAYOUT_PENDING);
      link.release();
    },
  },
  {
    message: "a held question on a full call stack",
    stackIsFull: true,
    send: (link: LayoutLink) => {
      link.hold();
      expect(() => link.boundsGrow(TABLE_BOUNDS)).toThrow(LAYOUT_PENDING);
      link.release();
    },
  },
  {
    message: "a question sent at once",
    stackIsFull: false,
    send: (link: LayoutLink) => {
      expect(() => link.boundsGrow(TABLE_BOUNDS)).toThrow(LAYOUT_PENDING);
    },
  },
  {
    message: "a batch of questions",
    stackIsFull: false,
    send: (link: LayoutLink, laid: ILaidTrack) => {
      link.hold();
      expect(() => laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, STRAIGHT_STUDS)).toThrow(
        LAYOUT_PENDING,
      );
      link.release();
    },
  },
])(
  "starts the layout worker again when $message couldn't be sent, and gets every answer",
  async ({ send, stackIsFull }) => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    let started = 0;
    let refuses = false;
    const container = new Container();
    container.load(
      ...mainThreadModules({
        bundleBaseUrl: "unused",
        disclaimer: "unused",
        engine: await layoutEngine(),
        startLayoutWorker: () => {
          started++;
          const port = worker.start();
          return {
            postMessage: (message, transfer) => {
              if (!refuses) return port.postMessage(message, transfer);
              refuses = false;
              throw new Error("the message can't be copied");
            },
            addEventListener: (type, listener) => port.addEventListener(type, listener),
            onFailure: () => undefined,
          };
        },
        layoutDrive: worker.drive,
      }),
    );
    await container.get(LAYOUT_MODULE).install();
    const laid = container.get(LAID_TRACK);
    const link = container.get(LAYOUT_LINK);
    const answers = () => [
      link.boundsGrow(TABLE_BOUNDS),
      laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, STRAIGHT_STUDS),
    ];
    refuses = true;
    if (stackIsFull) {
      vi.stubGlobal("queueMicrotask", () => {
        throw new Error(FULL_STACK);
      });
    }
    send(link, laid);
    vi.unstubAllGlobals();
    if (stackIsFull) {
      link.hold();
      link.release();
    }
    const answered = await Promise.race([
      link.settle(answers).then((all) => all.length),
      new Promise((resolve) => setTimeout(() => resolve("never"), 2_000)),
    ]);

    expect({ answered, started, state: link.status.state }).toEqual({
      answered: 2,
      started: 2,
      state: "loaded",
    });
  },
);

const orNever = <T>(answer: Promise<T>): Promise<T | "never"> =>
  Promise.race([
    answer,
    new Promise<"never">((resolve) => setTimeout(() => resolve("never"), 2_000)),
  ]);

function editsIn(words: Float64Array, count: number): number[][] {
  const edits: number[][] = [];
  for (let at = 0; at < count;) {
    const asking = words[at] === LAYOUT_BATCH.ask;
    const head = asking ? 4 : 3;
    const end = at + head + (words[at + head - 1] ?? 0);
    if (!asking) edits.push([words[at + 1] ?? 0, ...words.slice(at + head, end)]);
    at = end;
  }
  return edits;
}

function stoppedAtEveryWord(write: () => void): number {
  const { push, copy } = LayoutWords.prototype;
  let left = 0;
  const step = () => {
    left--;
    if (left === 0) throw new RangeError("the call stack is full");
  };
  const spies = [
    vi.spyOn(LayoutWords.prototype, "push").mockImplementation(function (this: LayoutWords, ...a) {
      step();
      push.apply(this, a);
    }),
    vi.spyOn(LayoutWords.prototype, "copy").mockImplementation(function (this: LayoutWords, ...a) {
      step();
      copy.apply(this, a);
    }),
  ];
  try {
    for (let stops = 0; ; stops++) {
      left = stops + 1;
      try {
        write();
      } catch (error) {
        if (!isLayoutPending(error) && left > 0) throw error;
      }
      if (left > 0) return stops;
    }
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

async function linkSpiedOn() {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const edits: number[][] = [];
  let started = 0;
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () => {
        started++;
        const port = worker.start();
        return {
          ...port,
          postMessage: (message, transfer) => {
            const { body } = message as { readonly body: LayoutRequest | LayoutWorkerStart };
            if (body.kind === "batch") edits.push(...editsIn(body.words, body.count));
            port.postMessage(message, transfer);
          },
        };
      },
      layoutDrive: worker.drive,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const laid = container.get(LAID_TRACK);
  const link = container.get(LAYOUT_LINK);
  const fit = (studs: number) => laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, studs);
  expect(() => fit(0)).toThrow(LAYOUT_PENDING);
  await link.idle();
  edits.length = 0;
  return { link, fit, edits, starts: () => started };
}

it("asks a question again when writing it stopped halfway, wherever it stopped", async () => {
  const { link, fit, starts } = await linkSpiedOn();
  let asked = 0;
  const stops = stoppedAtEveryWord(() => fit(++asked));
  const answered = await orNever(
    link.settle(() => Array.from({ length: asked }, (_, k) => fit(k + 1)).length),
  );

  expect({ stopped: stops > 4, answered, starts: starts() }).toEqual({
    stopped: true,
    answered: asked,
    starts: 1,
  });
});

it("tells the layout worker every change once and in order when writing stopped halfway, wherever it stopped", async () => {
  const { link, fit, edits, starts } = await linkSpiedOn();
  const told: number[] = [];
  let owner = 0;
  const stops = stoppedAtEveryWord(() => {
    owner++;
    const words = link.editWords();
    words.push(owner);
    words.push(TALL_LDU);
    link.edit(LAYOUT_EDIT.ownerTop);
    told.push(owner);
  });
  const answered = await orNever(link.settle(() => fit(1)));

  expect({ stopped: stops > 4, edits, answered: answered !== "never", starts: starts() }).toEqual({
    stopped: true,
    edits: told.map((raised) => [LAYOUT_EDIT.ownerTop, raised, TALL_LDU]),
    answered: true,
    starts: 1,
  });
});

it("sends a change whose writing stopped halfway even when nothing else is asked", async () => {
  const { link, edits } = await linkSpiedOn();
  const words = link.editWords();
  words.push(1);
  words.push(TALL_LDU);
  const stopped = vi.spyOn(LayoutWords.prototype, "copy").mockImplementation(() => {
    throw new RangeError("the call stack is full");
  });
  link.edit(LAYOUT_EDIT.ownerTop);
  stopped.mockRestore();
  link.flush();

  expect(edits).toEqual([[LAYOUT_EDIT.ownerTop, 1, TALL_LDU]]);
});

it("asks a hover again when writing it stopped halfway, wherever it stopped", async () => {
  const { link, pointAt } = await linkHovering((args) => [
    1,
    0,
    HOVER_FOLLOW.none,
    LAYOUT_ASK.accepts,
    HOVERED_AT + 1,
    0,
    1,
    args[HOVERED_AT] ?? 0,
  ]);
  pointAt(HOVERED_SPOT);
  const stops = stoppedAtEveryWord(() =>
    link.hover({ model: -1, volumes: -1, baseTop: 0, flags: 0, turnWalk: 0 }),
  );
  const waited = await orNever(link.idle());

  expect({ stopped: stops > 4, waited, spot: link.ask(LAYOUT_ASK.accepts).next() }).toEqual({
    stopped: true,
    waited: undefined,
    spot: HOVERED_SPOT,
  });
});

it("wakes whoever waits for the layout worker to go idle once the pins it opened have arrived", async () => {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker.start,
      layoutDrive: worker.drive,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  const pins = link.openPins([]);
  const owed = link.waiting;
  const idle = await Promise.race([
    link.idle().then(() => "idle"),
    new Promise((resolve) => setTimeout(() => resolve("stalled"), 2_000)),
  ]);
  await pins;

  expect({ owed, idle, waiting: link.waiting }).toEqual({
    owed: true,
    idle: "idle",
    waiting: false,
  });
});

it.each(["the layout engine stopped", "the layout worker stopped answering"])(
  "releases pending waits when the layout worker fails permanently: %s",
  async (reason) => {
    const failures: Array<(reason: string) => void> = [];
    let started = 0;
    const worker = (): RpcPort => {
      started++;
      const [main, other] = loopbackPorts();
      const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
        other,
        LAYOUT_RPC_PROTOCOL,
      );
      host.listen((request) => {
        if (request.kind !== "start") return;
        if (started === 1) {
          host.post({
            kind: "ready",
            protocol: LAYOUT_PROTOCOL,
            plugins: [],
            kinds: {},
            lattices: {},
          });
        } else {
          host.post({ kind: "failed", reason });
        }
      });
      return {
        postMessage: (message, transfer) => main.postMessage(message, transfer),
        addEventListener: (type, listener) => main.addEventListener(type, listener),
        onFailure: (listener) => {
          failures.push(listener);
        },
      };
    };
    const container = new Container();
    container.load(
      ...mainThreadModules({
        bundleBaseUrl: "unused",
        disclaimer: "unused",
        engine: await layoutEngine(),
        startLayoutWorker: worker,
        layoutDrive: NO_DRIVE,
      }),
    );
    await container.get(LAYOUT_MODULE).install();
    const link = container.get(LAYOUT_LINK);
    const laid = container.get(LAID_TRACK);
    const ask = () => laid.trackFitMiss(AT_ORIGIN, TURNED_AWAY, STRAIGHT_STUDS);
    const reported: string[] = [];
    link.onFailure((failure) => reported.push(failure));
    expect(ask).toThrow(LAYOUT_PENDING);
    link.flush();
    expect(link.waiting).toBe(true);
    const idle = link.idle().then(
      () => "idle",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    const settled = link.settle(ask).then(
      () => "settled",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    failures[0]?.(reason);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      Promise.all([idle, settled]),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("stalled"), 2_000);
      }),
    ]);
    clearTimeout(timer);
    expect(result).toEqual([reason, reason]);
    expect(reported).toEqual([reason]);
    expect(link.status.state).toBe("failed");
    await expect(link.idle()).rejects.toThrow(reason);
  },
);

it("lets go of track shapes and road views the page no longer uses after the layout engine has stopped for good", async () => {
  const failures: Array<(reason: string) => void> = [];
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: () => {
        const [main, other] = loopbackPorts();
        const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
          other,
          LAYOUT_RPC_PROTOCOL,
        );
        host.listen((request) => {
          if (request.kind !== "start") return;
          host.post({
            kind: "ready",
            protocol: LAYOUT_PROTOCOL,
            plugins: [],
            kinds: {},
            lattices: {},
          });
        });
        return {
          postMessage: (message, transfer) => main.postMessage(message, transfer),
          addEventListener: (type, listener) => main.addEventListener(type, listener),
          onFailure: (listener) => {
            failures.push(listener);
          },
        };
      },
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  const track = link.trackEngine();
  const roads = container.get(LAYOUT_ROADS);
  const clearance = track.clearanceNew();
  const kit = track.trackKitNew(NO_TRACK_PIECES);
  const views = Array.from({ length: MORE_ROAD_VIEWS_THAN_KEPT }, (_, id) =>
    roads.view([id], 1, 0),
  );
  failures[0]?.("the layout engine stopped");

  expect(link.status.state).toBe("failed");
  expect(() => {
    track.clearanceDrop(clearance);
    track.trackKitDrop(kit);
    for (const view of views) roads.dropView(view);
  }).not.toThrow();
  expect(track.clearanceCount(clearance)).toBe(0);
});

it("lets the page run while a stopped layout worker is replaced, so work waiting on it finishes", async () => {
  const failures: Array<(reason: string) => void> = [];
  const worker = (): RpcPort => {
    const [main, other] = messageChannelPorts({ count: 0 });
    const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
      other,
      LAYOUT_RPC_PROTOCOL,
    );
    const replacement = failures.length > 0;
    host.listen((request) => {
      if (request.kind === "start") {
        host.post({
          kind: "ready",
          protocol: LAYOUT_PROTOCOL,
          plugins: [],
          kinds: {},
          lattices: {},
        });
      } else if (
        replacement &&
        request.kind === "engine" &&
        request.call.op === "recheckNeighbours"
      ) {
        host.post({
          kind: "editor",
          ticket: request.call.ticket,
          answer: { op: "recheckNeighbours", neighbours: Int32Array.of(7) },
        });
      }
    });
    return {
      postMessage: (message, transfer) => main.postMessage(message, transfer),
      addEventListener: (type, listener) => main.addEventListener(type, listener),
      onFailure: (listener) => {
        failures.push(listener);
      },
    };
  };
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker,
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  const read = () => Array.from(link.recheckNeighbours(1));
  expect(read).toThrow(LAYOUT_PENDING);
  failures[0]?.("the layout worker stopped answering");

  let answer: number[] | null = null;
  let tries = 0;
  while (answer === null && tries < RESTART_TRIES) {
    tries++;
    try {
      answer = read();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      await link.idle();
    }
  }

  expect({ answer, tries, state: link.status.state }).toEqual({
    answer: [7],
    tries: 2,
    state: "loaded",
  });
});

it("keeps editor answers for each world state when an operation alternates between them, and asks again for a new state", async () => {
  const state = { world: 0, asked: 0, worlds: [] as number[] };
  const worker = (): RpcPort => {
    const [main, other] = messageChannelPorts({ count: 0 });
    const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
      other,
      LAYOUT_RPC_PROTOCOL,
    );
    host.listen((request) => {
      if (request.kind === "start") {
        host.post({
          kind: "ready",
          protocol: LAYOUT_PROTOCOL,
          plugins: [],
          kinds: {},
          lattices: {},
        });
      } else if (request.kind === "engine" && request.call.op === "recheckNeighbours") {
        state.asked++;
        host.post({
          kind: "editor",
          ticket: request.call.ticket,
          answer: {
            op: "recheckNeighbours",
            neighbours: Int32Array.of(state.worlds.shift() ?? -1),
          },
        });
      }
    });
    return main;
  };
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker,
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  const temporary = Float64Array.of(1);
  const permanent = Float64Array.of(2);
  const requested = new Set<number>();
  const read = (changed: boolean): number[] => {
    if (changed) {
      state.world ^= 1;
      link.changeWorld(temporary, 1);
    }
    try {
      if (!requested.has(state.world)) {
        requested.add(state.world);
        state.worlds.push(state.world);
      }
      return Array.from(link.recheckNeighbours(1));
    } finally {
      if (changed) {
        state.world ^= 1;
        link.changeWorld(temporary, 1);
      }
    }
  };
  const both = () => [read(false), read(true)];

  expect(both).toThrow(LAYOUT_PENDING);
  await link.idle();
  expect(both).toThrow(LAYOUT_PENDING);
  await link.idle();
  expect(both()).toEqual([[0], [1]]);
  expect(both()).toEqual([[0], [1]]);
  expect(state.asked).toBe(2);

  state.world = 2;
  link.changeWorld(permanent, 1);
  expect(() => read(false)).toThrow(LAYOUT_PENDING);
  await link.idle();
  expect(read(false)).toEqual([2]);
  expect(state.asked).toBe(3);
});

it("keeps every pending and recent editor answer when one operation asks more questions than the cache usually holds", async () => {
  const state = { asked: 0 };
  const worker = (): RpcPort => {
    const [main, other] = messageChannelPorts({ count: 0 });
    const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
      other,
      LAYOUT_RPC_PROTOCOL,
    );
    host.listen((request) => {
      if (request.kind === "start") {
        host.post({
          kind: "ready",
          protocol: LAYOUT_PROTOCOL,
          plugins: [],
          kinds: {},
          lattices: {},
        });
      } else if (request.kind === "engine" && request.call.op === "recheckNeighbours") {
        state.asked++;
        host.post({
          kind: "editor",
          ticket: request.call.ticket,
          answer: {
            op: "recheckNeighbours",
            neighbours: Int32Array.of(request.call.owner * 3 + 1),
          },
        });
      }
    });
    return main;
  };
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker,
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  const owners = Array.from({ length: 613 }, (_, k) => k + 7);
  const readAll = (): number[] => {
    const values: number[] = [];
    let pending = false;
    for (const owner of owners) {
      try {
        values.push(link.recheckNeighbours(owner)[0] ?? -1);
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        pending = true;
      }
    }
    if (pending) throw LAYOUT_PENDING;
    return values;
  };

  expect(readAll).toThrow(LAYOUT_PENDING);
  await link.idle();
  expect(readAll()).toEqual(owners.map((owner) => owner * 3 + 1));
  expect(state.asked).toBe(owners.length);
});

it("reads each of 700 model builds without asking again when the world changes before their answers are read", async () => {
  const asked: number[] = [];
  const worker = (): RpcPort => {
    const [main, other] = messageChannelPorts({ count: 0 });
    const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
      other,
      LAYOUT_RPC_PROTOCOL,
    );
    host.listen((request) => {
      if (request.kind === "start") {
        host.post({
          kind: "ready",
          protocol: LAYOUT_PROTOCOL,
          plugins: [],
          kinds: {},
          lattices: {},
        });
      } else if (request.kind === "engine" && request.call.op === "modelBuild") {
        const { staged, ticket } = request.call;
        asked.push(staged.words[0] ?? -1);
        host.post({ kind: "editor", ticket, answer: { op: "modelBuild", out: staged.words } });
      }
    });
    return main;
  };
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker: worker,
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(LAYOUT_MODULE).install();
  const link = container.get(LAYOUT_LINK);
  const numbers = Array.from({ length: 700 }, (_, number) => number);
  const read = () =>
    numbers.map((number) => {
      try {
        const out = link.modelBuild({
          words: Uint32Array.of(number),
          floats: new Float64Array(0),
          shapes: { shapes: 0, sections: 0, groupUnits: 0 },
          parts: 0,
          faces: 0,
          instances: 0,
          submodels: 0,
        });
        return out[0];
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        return "waits";
      }
    });

  expect(new Set(read())).toEqual(new Set(["waits"]));
  link.changeWorld(Float64Array.of(1), 1);
  await link.idle();
  expect(read()).toEqual(numbers);
  link.changeWorld(Float64Array.of(2), 1);
  expect(read()).toEqual(numbers);
  expect(asked).toEqual(numbers);
});
