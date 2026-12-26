import { Worker } from "node:worker_threads";
import { inBatchOrder } from "./batch-lanes.ts";
import type { CompileReply, CompileRequest, CompileThreadData } from "./compile-thread.ts";

const COMPILE_THREAD = new URL("./compile-thread.ts", import.meta.url);
const THREAD_NODE_OPTIONS = ["--experimental-transform-types", "--no-warnings"];

export type ReadBatch<Result> = (
  batch: ReadonlyArray<string>,
  compiled: ReadonlyMap<string, Uint8Array>,
) => Result;

export interface BatchCompiler {
  each<Result>(
    batches: ReadonlyArray<ReadonlyArray<string>>,
    vocabulary: ReadonlyArray<string>,
    read: ReadBatch<Result>,
  ): Promise<ReadonlyArray<Result>>;
}

function startThread(data: CompileThreadData): Promise<Worker> {
  const worker = new Worker(COMPILE_THREAD, { workerData: data, execArgv: THREAD_NODE_OPTIONS });
  worker.unref();
  return new Promise((resolve, reject) => {
    worker.once("error", reject);
    worker.once("message", () => {
      worker.off("error", reject);
      resolve(worker);
    });
  });
}

function compiledOn(
  worker: Worker,
  request: CompileRequest,
): Promise<ReadonlyMap<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void): void => {
      for (const event of ["message", "error", "exit"]) worker.removeAllListeners(event);
      finish();
    };
    worker
      .on("message", (reply: CompileReply) =>
        settle(() => {
          if (reply.kind === "compiled") resolve(reply.parts);
          else reject(new Error(`a compile thread failed: ${reply.message}`));
        }),
      )
      .on("error", (error: Error) => settle(() => reject(error)))
      .on("exit", (code: number) =>
        settle(() => reject(new Error(`a compile thread exited with code ${code}`))),
      );
    worker.postMessage(request, []);
  });
}

export class CompileThreads implements BatchCompiler {
  private readonly workers: ReadonlyArray<Worker>;

  private constructor(workers: ReadonlyArray<Worker>) {
    this.workers = workers;
  }

  static async start(data: CompileThreadData, count: number): Promise<CompileThreads> {
    if (!Number.isInteger(count) || count < 1) throw new Error(`${count} is not a thread count`);
    const starting = Array.from({ length: count }, () => startThread(data));
    const started = await Promise.allSettled(starting);
    const workers = started.flatMap((thread) =>
      thread.status === "fulfilled" ? [thread.value] : [],
    );
    const failed = started.find((thread) => thread.status === "rejected");
    if (failed) {
      await Promise.all(workers.map((worker) => worker.terminate()));
      throw failed.reason;
    }
    return new CompileThreads(workers);
  }

  get count(): number {
    return this.workers.length;
  }

  each<Result>(
    batches: ReadonlyArray<ReadonlyArray<string>>,
    vocabulary: ReadonlyArray<string>,
    read: ReadBatch<Result>,
  ): Promise<ReadonlyArray<Result>> {
    return inBatchOrder(
      batches,
      this.workers.map(
        (worker) => async (references: ReadonlyArray<string>) =>
          read(references, await compiledOn(worker, { references, vocabulary })),
      ),
    );
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.terminate()));
  }
}
