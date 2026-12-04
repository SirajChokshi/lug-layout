import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

const GENERATED_INPUTS_CLI = fileURLToPath(
  new URL("../../../tools/asset-pipeline/src/generated-inputs-cli.ts", import.meta.url),
);

export function setup(project: TestProject): void {
  const inputs = project.getProvidedContext().generatedInputs;
  const check = spawnSync(process.execPath, [GENERATED_INPUTS_CLI, ...inputs], {
    encoding: "utf8",
  });
  if (check.status === 0) return;
  process.stderr.write(check.stderr || `${GENERATED_INPUTS_CLI} exited with ${check.status}\n`);
  process.exit(1);
}
