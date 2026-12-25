import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const ENGINE_MODULE_FILES = {
  layout: "brick-layout.wasm",
  compiler: "brick-compile.wasm",
  sim: "brick-sim.wasm",
  plan: "brick-plan.wasm",
} as const;

export type EngineModuleName = keyof typeof ENGINE_MODULE_FILES;

const packageFiles = createRequire(import.meta.url);

function builtFile(name: EngineModuleName): string {
  const specifier = `@brr/engine-wasm/${ENGINE_MODULE_FILES[name]}`;
  try {
    return packageFiles.resolve(specifier);
  } catch {
    throw new Error(`${specifier} isn't built: run pnpm --filter @brr/engine-wasm build`);
  }
}

export async function engineModuleBytes(name: EngineModuleName): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await readFile(builtFile(name));
  return new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}
