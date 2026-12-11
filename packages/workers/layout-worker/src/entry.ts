import type { RpcPort } from "@brr/rpc";
import { LayoutWorkerHost, messageClock } from "./layout-worker-host.ts";

const scope: RpcPort = {
  postMessage: (message, transfer) => globalThis.postMessage(message, { transfer }),
  addEventListener: (type, listener) => globalThis.addEventListener(type, listener),
};

export const layoutWorker = new LayoutWorkerHost(scope, messageClock());
layoutWorker.serve();
