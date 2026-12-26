import {
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LAYOUT_PROTOCOL,
  LayoutWords,
  type LayoutReply,
  type LayoutRequest,
} from "@brr/domain";
import { LAYOUT_RPC_PROTOCOL, RpcEndpoint, type LayoutWorkerStart } from "@brr/rpc";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Worker } from "node:worker_threads";
import { afterEach, expect, it } from "vitest";

const workers: Worker[] = [];

afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.terminate();
});

function startedWorker(): RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply> {
  const worker = new Worker(new URL("./thread-entry.test-support.ts", import.meta.url), {
    execArgv: ["--experimental-transform-types", "--no-warnings"],
  });
  workers.push(worker);
  return new RpcEndpoint(
    {
      postMessage: (message, transfer) => {
        worker.postMessage(
          message,
          transfer.filter((item) => item instanceof ArrayBuffer),
        );
      },
      addEventListener: (_type, listener) => {
        worker.on("message", (data: unknown) => listener({ data }));
      },
    },
    LAYOUT_RPC_PROTOCOL,
  );
}

function nextReply(
  endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>,
): Promise<LayoutReply> {
  return new Promise((resolve) =>
    endpoint.listen((reply) => {
      if (reply.kind !== "alive" && reply.kind !== "recycle") resolve(reply);
    }),
  );
}

it("starts the shipped layout module on its own thread, says which protocol it speaks, and answers a question asked over the port", async () => {
  const endpoint = startedWorker();
  const ready = nextReply(endpoint);
  endpoint.post({
    kind: "start",
    module: new WebAssembly.Module(await engineModuleBytes("layout")),
  });
  const started = await ready;
  const origin = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const args = [0, 0, ...origin, ...origin, 1];
  const words = new LayoutWords();
  for (const word of [LAYOUT_BATCH.ask, LAYOUT_ASK.trackFitMiss, 7, args.length, ...args]) {
    words.push(word);
  }
  const answered = nextReply(endpoint);
  endpoint.post({ kind: "batch", words: words.words, count: words.count });
  const answer = await answered;

  expect({
    started: started.kind === "ready" ? started.protocol : started.kind,
    answer:
      answer.kind === "answer"
        ? {
            op: answer.op,
            generation: answer.generation,
            words: answer.answerCount,
            error: answer.error,
          }
        : answer.kind,
  }).toEqual({
    started: LAYOUT_PROTOCOL,
    answer: { op: LAYOUT_ASK.trackFitMiss, generation: 7, words: 4, error: null },
  });
}, 60_000);

it("returns only the arguments and answer of each question after a large track query", async () => {
  const endpoint = startedWorker();
  const ready = nextReply(endpoint);
  endpoint.post({
    kind: "start",
    module: new WebAssembly.Module(await engineModuleBytes("layout")),
  });
  await ready;

  const ask = async (op: number, generation: number, args: ReadonlyArray<number>) => {
    const words = Float64Array.from([LAYOUT_BATCH.ask, op, generation, args.length, ...args]);
    const answered = nextReply(endpoint);
    endpoint.post({ kind: "batch", words, count: words.length });
    const answer = await answered;
    if (answer.kind !== "answer") throw new Error(`unexpected reply ${answer.kind}`);
    return answer;
  };

  const ends = 200;
  const large = [0, 0, ends];
  for (let end = 0; end < ends; end++) {
    large.push(end * 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  }
  const first = await ask(LAYOUT_ASK.networkAmong, 1, large);
  const small = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  const second = await ask(LAYOUT_ASK.trackFitMiss, 2, small);

  expect(first.error).toBeNull();
  expect(second.error).toBeNull();
  expect(Array.from(first.args.subarray(0, first.argCount))).toEqual(large);
  expect(Array.from(second.args.subarray(0, second.argCount))).toEqual(small);
  expect(Array.from(second.answer.subarray(0, second.answerCount))).toHaveLength(4);
  for (const reply of [first, second]) {
    const buffers = new Set([reply.args.buffer, reply.answer.buffer]);
    let bytes = 0;
    for (const buffer of buffers) bytes += buffer.byteLength;
    expect(bytes).toBe((reply.argCount + reply.answerCount) * Float64Array.BYTES_PER_ELEMENT);
  }
}, 60_000);
