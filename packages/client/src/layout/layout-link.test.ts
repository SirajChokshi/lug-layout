import {
  LAID_TRACK_OWNER,
  LAYOUT_BATCH,
  LAYOUT_PROTOCOL,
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
import { LINK_SILENCE_LIMIT_MS } from "@brr/catalog/link-silence-limit";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { ENGINE_MODULES, LAID_TRACK, LAYOUT_LINK, LAYOUT_MODULE } from "../tokens.ts";
import { isLayoutPending, LAYOUT_PENDING, LAYOUT_SCRIPT_UNLOADED } from "./layout-link.ts";
import {
  layoutEngine,
  layoutKernelForTests,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "./layout-module.test-support.ts";

const AT_ORIGIN: KernelZetaPose = { position: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], heading: 0 };
const TURNED_AWAY: KernelZetaPose = { position: [16n, 0n, 0n, 0n, 3n, 0n, 0n, 0n], heading: 9 };
const STRAIGHT_STUDS = 1;
const LONG_QUESTION_ENDS = 120;
const LONG_ANSWER_WORDS = 1024;
const NO_DRIVE = { until: () => undefined };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

type ScriptFate = "arrives" | "never arrives" | "doesn't load";

async function startedThrough(fates: ReadonlyArray<ScriptFate>) {
  const workers: Array<{ terminated: boolean }> = [];
  const startLayoutWorker = (): RpcPort => {
    const fate = fates[workers.length] ?? "arrives";
    const state = { terminated: false };
    workers.push(state);
    const main = fate === "arrives" ? longAnswerWorker() : loopbackPorts()[0];
    return {
      postMessage: (message, transfer) => main.postMessage(message, transfer),
      addEventListener: (type, listener) => main.addEventListener(type, listener),
      onFailure: (listener) => {
        if (fate === "doesn't load") queueMicrotask(() => listener(LAYOUT_SCRIPT_UNLOADED));
      },
      terminate: () => {
        state.terminated = true;
      },
    };
  };
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker,
      layoutDrive: NO_DRIVE,
    }),
  );
  await container.get(ENGINE_MODULES).module("layout");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const layout = container.get(LAYOUT_MODULE);
  const states: string[] = [];
  const install = () => layout.install().then(({ state }) => states.push(state));
  return { workers, states, install };
}

it("ends a layout worker that hasn't started within the link's silence limit and starts another when asked again, which then loads and isn't timed out", async () => {
  const { workers, states, install } = await startedThrough(["never arrives"]);
  const first = install();
  await vi.advanceTimersByTimeAsync(LINK_SILENCE_LIMIT_MS - 1);
  const justBefore = [...states];
  await vi.advanceTimersByTimeAsync(1);
  await first;
  await install();
  await vi.advanceTimersByTimeAsync(10 * LINK_SILENCE_LIMIT_MS);

  expect({ justBefore, states, workers }).toEqual({
    justBefore: [],
    states: ["unreachable", "loaded"],
    workers: [{ terminated: true }, { terminated: false }],
  });
});

it("asks to be tried again while the layout worker's script doesn't load, up to four times in a row while the browser is online and without counting the ones it was offline for", async () => {
  const online = await startedThrough(Array.from({ length: 4 }, () => "doesn't load" as const));
  for (let k = 0; k < 4; k++) await online.install();
  vi.useRealTimers();
  vi.stubGlobal("navigator", { onLine: false });
  const offline = await startedThrough(Array.from({ length: 6 }, () => "doesn't load" as const));
  for (let k = 0; k < 7; k++) await offline.install();

  expect({ online: online.states, offline: offline.states }).toEqual({
    online: ["unreachable", "unreachable", "unreachable", "failed"],
    offline: [...Array.from({ length: 6 }, () => "unreachable"), "loaded"],
  });
});
