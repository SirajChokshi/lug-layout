import { parentPort, workerData } from "node:worker_threads";
import { crossingEditSequences } from "./level-crossings.test-support.ts";

const data: unknown = workerData;
if (
  parentPort === null ||
  typeof data !== "object" ||
  data === null ||
  !("index" in data) ||
  !("count" in data) ||
  typeof data.index !== "number" ||
  typeof data.count !== "number"
) {
  throw new Error("level-crossing test thread needs an index and a count");
}

parentPort.postMessage(crossingEditSequences(data.index, data.count), []);
