import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { installSimEngine } from "@brr/sim";

installSimEngine(new WebAssembly.Module(await engineModuleBytes("sim")));
