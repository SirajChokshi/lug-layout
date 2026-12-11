import {
  LAID_TRACK_OWNER,
  LAYOUT_PROTOCOL,
  type KernelZetaPose,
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
} from "./layout-module.test-support.ts";

const AT_ORIGIN: KernelZetaPose = { position: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], heading: 0 };
const TURNED_AWAY: KernelZetaPose = { position: [16n, 0n, 0n, 0n, 3n, 0n, 0n, 0n], heading: 9 };
const HELD_PLATES = 0;
const OPEN_PLATES = 1;
const LONG_QUESTION_ENDS = 120;
const LONG_ANSWER_WORDS = 1024;
const NO_DRIVE = { until: () => undefined };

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
    } else if (request.kind === "ask") {
      host.post({
        kind: "answer",
        op: request.op,
        generation: request.generation,
        args: request.args,
        argCount: request.count,
        answer,
        answerCount: LONG_ANSWER_WORDS,
        firstShape: 0,
        shapes: null,
        error: null,
      });
    }
  });
  return main;
}

function countedChannel(posted: { count: number }): readonly [RpcPort, RpcPort] {
  const channel = new MessageChannel();
  channel.port1.start();
  channel.port2.start();
  const main: RpcPort = {
    postMessage: (message, transfer) => {
      posted.count++;
      channel.port1.postMessage(message, transfer);
    },
    addEventListener: (type, listener) => channel.port1.addEventListener(type, listener),
  };
  return [main, channel.port2];
}

it("asks the layout module across a real message channel: the first ask waits for the reply, the same ask then reads the module's own answer, and asking it again posts nothing", async () => {
  const posted = { count: 0 };
  const worker = loopbackLayout(layoutKernelOf, () => countedChannel(posted));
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
  const ask = () => laid.trackEndMiss(AT_ORIGIN, HELD_PLATES, TURNED_AWAY, OPEN_PLATES);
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

  expect({
    state: status.state,
    waited,
    answered,
    again,
    postedAgain: posted.count - before,
  }).toEqual({
    state: "loaded",
    waited: true,
    answered: kernel.trackEndMiss(AT_ORIGIN, HELD_PLATES, TURNED_AWAY, OPEN_PLATES),
    again: { kind: "turned", count: 1 },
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
