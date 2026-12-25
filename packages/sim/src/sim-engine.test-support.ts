import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { installSimEngine } from "./sim-engine.ts";

installSimEngine(new WebAssembly.Module(await engineModuleBytes("sim")));
