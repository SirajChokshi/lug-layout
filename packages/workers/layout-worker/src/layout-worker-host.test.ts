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
            sentArgs: Array.from(answer.args),
            sentAnswerWords: answer.answer.length,
            error: answer.error,
          }
        : answer.kind,
  }).toEqual({
    started: LAYOUT_PROTOCOL,
    answer: {
      op: LAYOUT_ASK.trackFitMiss,
      generation: 7,
      words: 4,
      sentArgs: args,
      sentAnswerWords: 4,
      error: null,
    },
  });
}, 60_000);
