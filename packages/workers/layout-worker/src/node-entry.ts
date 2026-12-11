import type { RpcPort } from "@brr/rpc";
import { parentPort } from "node:worker_threads";
import { LayoutWorkerHost, messageClock } from "./layout-worker-host.ts";

const parent = parentPort;
if (!parent) throw new Error("the layout worker runs only as a worker thread");
const port: RpcPort = {
  postMessage: (message) => parent.postMessage(message),
  addEventListener: (_type, listener) => {
    parent.on("message", (data: unknown) => listener({ data }));
  },
};
new LayoutWorkerHost(port, messageClock()).serve();
