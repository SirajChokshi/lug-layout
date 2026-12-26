import { parentPort } from "node:worker_threads";

const parent = parentPort;
if (!parent) throw new Error("the layout worker runs only as a worker thread");
export const workerScope = Object.assign(globalThis, {
  postMessage: (message: unknown, options: { readonly transfer: ReadonlyArray<unknown> }) => {
    parent.postMessage(
      message,
      options.transfer.filter((item) => item instanceof ArrayBuffer),
    );
  },
  addEventListener: (_type: "message", listener: (event: { data: unknown }) => void) => {
    parent.on("message", (data: unknown) => listener({ data }));
  },
});
