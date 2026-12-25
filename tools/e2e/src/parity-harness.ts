import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { Worker } from "node:worker_threads";

const MISMATCHES_SHOWN = 20;

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

export async function libraryPaths(root: string): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    paths.set(relative(root, path).replaceAll("\\", "/").toLowerCase(), path);
  }
  return paths;
}

export function runWorker<TResult>(script: string, job: unknown): Promise<TResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(script), {
      workerData: job,
      execArgv: process.execArgv,
    });
    worker.once("message", (result: TResult) => resolve(result));
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0) reject(new Error(`parity worker exited with ${code}`));
    });
  });
}

export function printMismatches(mismatches: ReadonlyArray<string>): void {
  for (const mismatch of mismatches.slice(0, MISMATCHES_SHOWN))
    process.stdout.write(`  ${mismatch}\n`);
  if (mismatches.length > MISMATCHES_SHOWN)
    process.stdout.write(`  and ${mismatches.length - MISMATCHES_SHOWN} more\n`);
}
