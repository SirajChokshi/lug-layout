import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { repositoryInputs } from "./repository.ts";
import { EVERY_JOB, filesByCheck, runScope, scopeOutputs, type RunScope } from "./run-scope.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

function scopeOf(files: string | undefined, workflowBefore: string | undefined): RunScope {
  if (files === undefined) return EVERY_JOB;
  return runScope({
    files: readFileSync(files, "utf8")
      .split("\n")
      .filter((file) => file !== ""),
    workflowBefore: workflowBefore === undefined ? null : readFileSync(workflowBefore, "utf8"),
    ...repositoryInputs(repoRoot),
  });
}

const { values } = parseArgs({
  options: {
    files: { type: "string" },
    "workflow-before": { type: "string" },
    "by-check": { type: "string" },
  },
});
if (values["by-check"] !== undefined) {
  const files = readFileSync(values["by-check"], "utf8")
    .split("\n")
    .filter((file) => file !== "");
  process.stdout.write(
    JSON.stringify(Object.fromEntries(filesByCheck(files, repositoryInputs(repoRoot)))),
  );
} else process.stdout.write(`${scopeOutputs(scopeOf(values.files, values["workflow-before"]))}\n`);
