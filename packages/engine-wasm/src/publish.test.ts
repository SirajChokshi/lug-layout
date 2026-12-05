import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const PUBLISH = fileURLToPath(new URL("./publish.ts", import.meta.url));
const BUILD_OUTPUTS = Array.from({ length: 4 }, (_, build) => `build-${build}.wasm`);
const PROC = "/proc";
const WAITING_FOR_A_FIFO_WRITER = "wait_for_partner";
const PROC_POLL_MS = 5;
const PUBLISHER_STARTUP_WITHOUT_PROC_MS = 500;
const MODULE = Uint8Array.from({ length: 1 << 20 }, (_, index) => index % 251);
const OLDER_MODULE = Uint8Array.from({ length: 1 << 10 }, (_, index) => index % 7);

interface Publisher {
  readonly pid: number;
  readonly exited: Promise<number | null>;
}

let work = "";

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "engine-wasm-publish-"));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

function publish(built: string, published: string): Publisher {
  const child = spawn(process.execPath, [PUBLISH, built, published], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (child.pid === undefined) throw new Error(`could not start ${PUBLISH}`);
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  return { pid: child.pid, exited };
}

async function parentOf(pid: string): Promise<number | undefined> {
  const stat = await readFile(join(PROC, pid, "stat"), "utf8").catch(() => "");
  const [, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return parent === undefined ? undefined : Number(parent);
}

async function publishersWaitingForTheirBuild(publishers: ReadonlyArray<number>): Promise<number> {
  const pids = (await readdir(PROC)).filter((entry) => /^\d+$/u.test(entry));
  const parents = new Map(
    await Promise.all(pids.map(async (pid) => [Number(pid), await parentOf(pid)] as const)),
  );
  const publisherOf = (pid: number): number | undefined => {
    let ancestor: number | undefined = pid;
    while (ancestor !== undefined && !publishers.includes(ancestor)) {
      ancestor = parents.get(ancestor);
    }
    return ancestor;
  };
  const waiting = await Promise.all(
    pids.map(async (pid) => {
      const publisher = publisherOf(Number(pid));
      if (publisher === undefined) return undefined;
      const wchan = await readFile(join(PROC, pid, "wchan"), "utf8").catch(() => "");
      return wchan.trim() === WAITING_FOR_A_FIFO_WRITER ? publisher : undefined;
    }),
  );
  return new Set(waiting.filter((publisher) => publisher !== undefined)).size;
}

async function untilEveryPublisherWaitsForItsBuild(
  publishers: ReadonlyArray<Publisher>,
): Promise<void> {
  if (!existsSync(PROC)) {
    await sleep(PUBLISHER_STARTUP_WITHOUT_PROC_MS);
    return;
  }
  const pids = publishers.map(({ pid }) => pid);
  while ((await publishersWaitingForTheirBuild(pids)) < pids.length) await sleep(PROC_POLL_MS);
}

async function finishBuild(output: string): Promise<void> {
  const handle = await open(output, "w");
  try {
    await handle.writeFile(MODULE);
  } finally {
    await handle.close();
  }
}

it.each([
  ["a fresh dist", undefined],
  ["a dist holding an older module", OLDER_MODULE],
])(
  "builds that finish at the same instant each publish the whole module into %s",
  async (_, older) => {
    const dist = join(work, "dist");
    const published = join(dist, "brick-layout.wasm");
    if (older !== undefined) {
      await mkdir(dist);
      await writeFile(published, older);
    }
    const outputs = BUILD_OUTPUTS.map((name) => join(work, name));
    for (const output of outputs) execFileSync("mkfifo", [output]);

    const publishers = outputs.map((output) => publish(output, published));
    await untilEveryPublisherWaitsForItsBuild(publishers);
    await Promise.allSettled(outputs.map(finishBuild));

    expect(await Promise.all(publishers.map(({ exited }) => exited))).toEqual(outputs.map(() => 0));
    expect(await readdir(dist)).toEqual(["brick-layout.wasm"]);
    expect((await readFile(published)).equals(MODULE)).toBe(true);
  },
);
