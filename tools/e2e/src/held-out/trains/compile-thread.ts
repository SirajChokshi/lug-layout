import { parentPort, workerData } from "node:worker_threads";
import { compileBatch, type CompileJob } from "./compile-batch.ts";
import { PinnedLibrary } from "./pinned-library.ts";

export interface CompileThreadData {
  readonly repoRoot: string;
  readonly extractRoot: string;
  readonly module: WebAssembly.Module;
  readonly job: CompileJob;
}

export interface CompileRequest {
  readonly references: ReadonlyArray<string>;
  readonly vocabulary: ReadonlyArray<string>;
}

export type CompileReply =
  | { readonly kind: "compiled"; readonly parts: ReadonlyMap<string, Uint8Array> }
  | { readonly kind: "failed"; readonly message: string };

if (!parentPort) throw new Error("the compile thread runs as a worker");
const port = parentPort;
const { repoRoot, extractRoot, module, job } = workerData as CompileThreadData;
const library = await PinnedLibrary.open(repoRoot, extractRoot);
port.on("message", async ({ references, vocabulary }: CompileRequest) => {
  let reply: CompileReply;
  try {
    reply = {
      kind: "compiled",
      parts: await compileBatch(module, job, library, references, vocabulary),
    };
  } catch (error) {
    reply = { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }
  port.postMessage(reply);
});
port.postMessage("ready");
