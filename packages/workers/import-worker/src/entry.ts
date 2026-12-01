import { Container } from "inversify";
import { importWorkerModules } from "./import-worker.module.ts";
import { IMPORT_WORKER_HOST } from "./tokens.ts";

const compilerUrl = new URL("@brr/compile-wasm/brick-compile.wasm", import.meta.url).href;
const container = new Container();
container.load(...importWorkerModules(self, compilerUrl));
container.get(IMPORT_WORKER_HOST).serve();
