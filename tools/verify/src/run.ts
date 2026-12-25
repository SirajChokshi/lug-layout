import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { stdout } from "node:process";
import { REPO_ROOT } from "./git.ts";
import type { Step } from "./steps.ts";

export interface StepResult {
  readonly id: string;
  readonly command: string;
  readonly exitCode: number;
  readonly seconds: number;
  readonly inputs: string;
  readonly ranOn: string;
}

const PASSES_FILE = "passes.json";
const TAIL_LINES = 40;

function readPasses(file: string): ReadonlyArray<StepResult> {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as StepResult[]) : [];
}

function runStep(step: Step, inputs: string, head: string, log: string): Promise<StepResult> {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const stream = createWriteStream(log);
    const child = spawn("bash", ["-c", step.command], {
      cwd: REPO_ROOT,
      env: { ...process.env, CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.pipe(stream, { end: false });
    child.stderr.pipe(stream, { end: false });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      stream.end(() =>
        resolve({
          id: step.id,
          command: step.command,
          exitCode: exitCode ?? 1,
          seconds: (performance.now() - started) / 1000,
          inputs,
          ranOn: head,
        }),
      );
    });
  });
}

function batches(steps: ReadonlyArray<Step>): ReadonlyArray<ReadonlyArray<Step>> {
  const grouped: Step[][] = [];
  for (const step of steps) {
    const last = grouped.at(-1);
    if (step.beside === true && last?.[0]?.beside === true) last.push(step);
    else grouped.push([step]);
  }
  return grouped;
}

export async function runSteps(
  steps: ReadonlyArray<Step>,
  head: string,
  inputsOf: (step: Step) => string,
  wholeLogs = false,
): Promise<ReadonlyArray<StepResult>> {
  const directory = join(REPO_ROOT, ".cache", "verify");
  mkdirSync(directory, { recursive: true });
  const passesFile = join(directory, PASSES_FILE);
  const passes = [...readPasses(passesFile)];
  const passOf = (step: Step): StepResult | undefined =>
    passes.find(
      (pass) =>
        pass.id === step.id && pass.command === step.command && pass.inputs === inputsOf(step),
    );
  for (const batch of batches(steps)) {
    const pending = batch.filter((step) => passOf(step) === undefined);
    for (const step of batch) {
      stdout.write(`${pending.includes(step) ? "run   " : "passed"} ${step.id}: ${step.command}\n`);
    }
    const results = await Promise.all(
      pending.map((step) => runStep(step, inputsOf(step), head, join(directory, `${step.id}.log`))),
    );
    const failed = results.filter(({ exitCode }) => exitCode !== 0);
    passes.push(...results.filter(({ exitCode }) => exitCode === 0));
    writeFileSync(`${passesFile}.new`, JSON.stringify(passes));
    renameSync(`${passesFile}.new`, passesFile);
    for (const { id, seconds } of results) {
      if (wholeLogs) stdout.write(readFileSync(join(directory, `${id}.log`), "utf8"));
      stdout.write(`       ${id} took ${seconds.toFixed(0)} s\n`);
    }
    for (const { id, exitCode } of failed) {
      const log = join(directory, `${id}.log`);
      const tail = readFileSync(log, "utf8").trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
      stdout.write(`\n${id} exited with ${exitCode} (${log}):\n${tail}\n`);
    }
    if (failed.length > 0) throw new Error(`${failed.map(({ id }) => id).join(", ")} failed`);
  }
  return steps.flatMap((step) => passOf(step) ?? []);
}
