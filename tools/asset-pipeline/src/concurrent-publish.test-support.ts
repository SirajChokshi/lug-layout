import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DriverSpec } from "./concurrent-publish-driver.test-support.ts";

const DRIVER = fileURLToPath(
  new URL("./concurrent-publish-driver.test-support.ts", import.meta.url),
);

export interface DriverExit {
  readonly code: number | null;
  readonly stderr: string;
}

interface Driver {
  readonly child: ChildProcessWithoutNullStreams;
  readonly said: (line: string) => Promise<void>;
  readonly exited: Promise<DriverExit>;
}

function startDriver(specPath: string): Driver {
  const child = spawn(process.execPath, [DRIVER, specPath]);
  let stdout = "";
  let stderr = "";
  child.stdin.on("error", () => undefined);
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<DriverExit>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stderr }));
  });
  const said = (line: string): Promise<void> =>
    new Promise((resolve) => {
      const check = (): void => {
        if (stdout.split("\n").includes(line)) resolve();
      };
      child.stdout.on("data", check);
      child.once("close", () => resolve());
      check();
    });
  return { child, said, exited };
}

export async function raceDrivers(
  spec: DriverSpec,
  processes: number,
): Promise<ReadonlyArray<DriverExit>> {
  const directory = await mkdtemp(join(tmpdir(), "brr-race-"));
  try {
    const specPath = join(directory, "spec.json");
    await writeFile(specPath, JSON.stringify(spec));
    const drivers = Array.from({ length: processes }, () => startDriver(specPath));
    await Promise.all(drivers.map(({ said }) => said("ready")));
    for (const { child } of drivers) child.stdin.write("go\n");
    await Promise.all(drivers.map(({ said }) => said("published")));
    for (const { child } of drivers) child.stdin.end("finish\n");
    return await Promise.all(drivers.map(({ exited }) => exited));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
