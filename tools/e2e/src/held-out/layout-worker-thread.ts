import type { MainThreadConfig } from "@brr/client";
import { Worker } from "node:worker_threads";

export const startLayoutWorkerThread: NonNullable<MainThreadConfig["startLayoutWorker"]> = () => {
  const worker = new Worker(new URL("./layout-worker-thread-entry.ts", import.meta.url), {
    execArgv: ["--experimental-transform-types", "--no-warnings"],
  });
  worker.unref();
  return {
    postMessage: (message, transfer) => {
      worker.postMessage(
        message,
        transfer.filter((item) => item instanceof ArrayBuffer),
      );
    },
    addEventListener: (_type, listener) => {
      worker.on("message", (data: unknown) => listener({ data }));
    },
    onFailure: (listener) => {
      worker.on("error", (error: Error) => listener(error.message));
      worker.on("exit", (code: number) => {
        if (code !== 0) listener(`the layout worker stopped with code ${code}`);
      });
    },
  };
};
