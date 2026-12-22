import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { installSimEngine } from "./sim-engine.ts";

export const simEngine = new WebAssembly.Module(await engineModuleBytes("sim"));
installSimEngine(simEngine);
