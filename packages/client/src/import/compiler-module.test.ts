import { Container } from "inversify";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { COMPILER_MODULE } from "../tokens.ts";
import type { CompilerModuleSource } from "./compiler-module.ts";

const builtCompiler = new URL("../../../compile-wasm/dist/brick-compile.wasm", import.meta.url);

function compilerModule(source: CompilerModuleSource | undefined) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(source === undefined ? {} : { compilerModule: source }),
    }),
  );
  return container.get(COMPILER_MODULE);
}

it("compiles the compiler once per page, keyed by the SHA-256 of its bytes, and refuses to load when the app was composed without one", async () => {
  const bytes = new Uint8Array(await readFile(builtCompiler));
  const modules = compilerModule({ bytes });

  const [first, second] = await Promise.all([modules.load(), modules.load()]);
  const later = await modules.load();

  expect(second).toBe(first);
  expect(later).toBe(first);
  expect(first.key).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(WebAssembly.Module.exports(first.module).map((entry) => entry.name)).toContain("brr_call");
  await expect(compilerModule(undefined).load()).rejects.toThrow("without a compiler module");
});
