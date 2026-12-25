import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { inProcessPlanWorker, runJudge } from "./run-frame-judge.ts";

export function serveRunFramesInTests(): void {
  runJudge.prepare(() => ({
    port: inProcessPlanWorker(),
    engine: () => engineModuleBytes("plan").then((bytes) => new WebAssembly.Module(bytes)),
  }));
}
