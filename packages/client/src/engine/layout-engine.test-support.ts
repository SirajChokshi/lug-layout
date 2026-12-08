import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import type { EngineModuleSources } from "./engine-modules.ts";

let layoutBytes: Promise<Uint8Array<ArrayBuffer>> | null = null;

export async function layoutEngine(): Promise<EngineModuleSources> {
  layoutBytes ??= engineModuleBytes("layout");
  return { layout: { bytes: await layoutBytes }, compiler: null };
}
