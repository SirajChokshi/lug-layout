import {
  LAID_TRACK_OWNER,
  LAYOUT_BATCH,
  LAYOUT_PROTOCOL,
  type KernelEndFit,
  type KernelModelAt,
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
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { LAID_TRACK, LAYOUT_LINK, LAYOUT_MODULE } from "../tokens.ts";
import { isLayoutPending } from "./layout-link.ts";
import {
  layoutEngine,
  layoutKernelForTests,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "./layout-module.test-support.ts";

const AT_ORIGIN: KernelZetaPose = { position: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], heading: 0 };
const TURNED_AWAY: KernelZetaPose = { position: [16n, 0n, 0n, 0n, 3n, 0n, 0n, 0n], heading: 9 };
const HELD_PLATES = 0;
const OPEN_PLATES = 1;
const LONG_QUESTION_ENDS = 120;
const LONG_ANSWER_WORDS = 1024;
const NO_DRIVE = { until: () => undefined };
const MODEL_AT_ORIGIN: KernelModelAt = { x: 0, z: 0, plates: 0, rot: 0 };

function endFit(): KernelEndFit {
  return {
    along: 0,
    aside: 0,
    rise: 0,
    turn: 0,
    quarter: 0,
    skewed: false,
    fitted: false,
    fit: { x: 0, z: 0, plates: 0, rot: 0 },
  };
}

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

function longAnswerWorker(): RpcPort {
  const [main, worker] = loopbackPorts();
  const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
    worker,
    LAYOUT_RPC_PROTOCOL,
  );
  const answer = new Float64Array(LONG_ANSWER_WORDS).fill(1);
  host.listen((request) => {
    if (request.kind === "start") {
      host.post({ kind: "ready", protocol: LAYOUT_PROTOCOL, plugins: [], kinds: {}, lattices: {} });
    } else if (request.kind === "batch") {
      for (const asked of asksIn(request.words, request.count)) {
        host.post({
          kind: "answer",
          ...asked,
          answer,
          answerCount: LONG_ANSWER_WORDS,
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
  const ask = () => {
    const out = endFit();
    const found = laid.trackEndFit(
      MODEL_AT_ORIGIN,
      AT_ORIGIN,
      HELD_PLATES,
      TURNED_AWAY,
      OPEN_PLATES,
      out,
    );
    return { found, out };
  };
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
  const expected = endFit();
  const expectedFound = kernel.trackEndFit(
    MODEL_AT_ORIGIN,
    AT_ORIGIN,
    HELD_PLATES,
    TURNED_AWAY,
    OPEN_PLATES,
    expected,
  );

  expect({
    state: status.state,
    waited,
    answered,
    again,
    postedAgain: posted.count - before,
  }).toEqual({
    state: "loaded",
    waited: true,
    answered: { found: expectedFound, out: expected },
    again: { found: expectedFound, out: expected },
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
      startLayoutWorker: longAnswerWorker,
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
