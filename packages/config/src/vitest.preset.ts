import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const GENERATED_INPUTS_CHECK = fileURLToPath(
  new URL("./generated-inputs-check.ts", import.meta.url),
);

export type GeneratedInput =
  | "bundle"
  | "ldraw"
  | "ldraw-audit"
  | "shadow-library"
  | "shadow-source"
  | "library-connectors-extractor";

declare module "vitest" {
  interface ProvidedContext {
    generatedInputs: ReadonlyArray<GeneratedInput>;
  }
}

export const nodePreset = defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
  },
});

export function generatedInputsCheck(inputs: ReadonlyArray<GeneratedInput>) {
  return { globalSetup: [GENERATED_INPUTS_CHECK], provide: { generatedInputs: inputs } };
}

export function generatedInputsPreset(inputs: ReadonlyArray<GeneratedInput>) {
  return defineConfig({ test: { ...nodePreset.test, ...generatedInputsCheck(inputs) } });
}

export const domPreset = defineConfig({
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
  },
});
