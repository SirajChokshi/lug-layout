import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const PUBLISH = fileURLToPath(new URL("./publish.ts", import.meta.url));
const BUILD_OUTPUTS = Array.from({ length: 4 }, (_, build) => `build-${build}.wasm`);
const PROC = "/proc";
const OWN_THREADS = "/proc/self/task";
const WAITING_FOR_A_FIFO_WRITER = "wait_for_partner";
const UNREADABLE_WCHANS: ReadonlySet<string> = new Set(["", "0"]);
const PROC_POLL_MS = 5;
const PUBLISHER_STARTUP_WITHOUT_WCHAN_MS = 500;
const MODULE = Uint8Array.from({ length: 1 << 20 }, (_, index) => index % 251);
const OLDER_MODULE = Uint8Array.from({ length: 1 << 10 }, (_, index) => index % 7);

interface Publisher {
  readonly child: ChildProcess;
  readonly pid: number;
  readonly exited: Promise<number | null>;
}

function publish(built: string, published: string): Publisher {
  const child = spawn(process.execPath, [PUBLISH, built, published], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (child.pid === undefined) throw new Error(`could not start ${PUBLISH}`);
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  return { child, pid: child.pid, exited };
}

async function wchan(path: string): Promise<string> {
  return (await readFile(join(path, "wchan"), "utf8").catch(() => "")).trim();
}

async function wchanIsReadable(): Promise<boolean> {
  const threads = await readdir(OWN_THREADS).catch(() => []);
  const wchans = await Promise.all(threads.map((thread) => wchan(join(OWN_THREADS, thread))));
  return wchans.some((name) => !UNREADABLE_WCHANS.has(name));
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
      return (await wchan(join(PROC, pid))) === WAITING_FOR_A_FIFO_WRITER ? publisher : undefined;
    }),
  );
  return new Set(waiting.filter((publisher) => publisher !== undefined)).size;
}

async function untilEveryPublisherWaitsForItsBuild(
  publishers: ReadonlyArray<Publisher>,
  signal: AbortSignal,
): Promise<void> {
  if (!(await wchanIsReadable())) {
    await sleep(PUBLISHER_STARTUP_WITHOUT_WCHAN_MS, undefined, { signal });
    return;
  }
  const pids = publishers.map(({ pid }) => pid);
  while ((await publishersWaitingForTheirBuild(pids)) < pids.length) {
    const gone = publishers.find(
      ({ child }) => child.exitCode !== null || child.signalCode !== null,
    );
    if (gone !== undefined) {
      throw new Error(
        `publisher ${gone.pid} exited with ${gone.child.exitCode ?? gone.child.signalCode} before it waited for its build`,
      );
    }
    await sleep(PROC_POLL_MS, undefined, { signal });
  }
}

async function finishBuild(output: string): Promise<void> {
  const handle = await open(output, "w");
  try {
    await handle.writeFile(MODULE);
  } finally {
    await handle.close();
  }
}

async function releaseEveryPublisher(
  outputs: ReadonlyArray<string>,
  publishers: ReadonlyArray<Publisher>,
): Promise<void> {
  for (const output of outputs) {
    const writer = await open(output, constants.O_WRONLY | constants.O_NONBLOCK).catch(
      () => undefined,
    );
    await writer?.close();
  }
  for (const { child } of publishers) child.kill("SIGKILL");
}

it.for([
  ["a fresh dist", undefined],
  ["a dist holding an older module", OLDER_MODULE],
] as const)(
  "builds that finish at the same instant each publish the whole module into %s",
  async ([, older], { signal, onTestFinished }) => {
    const work = await mkdtemp(join(tmpdir(), "engine-wasm-publish-"));
    const dist = join(work, "dist");
    const published = join(dist, "brick-layout.wasm");
    if (older !== undefined) {
      await mkdir(dist);
      await writeFile(published, older);
    }
    const outputs = BUILD_OUTPUTS.map((name) => join(work, name));
    for (const output of outputs) execFileSync("mkfifo", [output]);

    const publishers = outputs.map((output) => publish(output, published));
    onTestFinished(async () => {
      await releaseEveryPublisher(outputs, publishers);
      await rm(work, { recursive: true, force: true });
    });
    await untilEveryPublisherWaitsForItsBuild(publishers, signal);
    await Promise.allSettled(outputs.map(finishBuild));

    expect(await Promise.all(publishers.map(({ exited }) => exited))).toEqual(outputs.map(() => 0));
    expect(await readdir(dist)).toEqual(["brick-layout.wasm"]);
    expect((await readFile(published)).equals(MODULE)).toBe(true);
  },
);

it("refuses a module that names this machine's cargo home, which would make it differ between machines", async ({
  onTestFinished,
}) => {
  const work = await mkdtemp(join(tmpdir(), "engine-wasm-publish-"));
  onTestFinished(() => rm(work, { recursive: true, force: true }));
  const cargoHome = join(work, "cargo-home-of-this-machine");
  const built = join(work, "built.wasm");
  const published = join(work, "dist", "brick-compile.wasm");
  const panicLocation = `${cargoHome}/registry/src/index.crates.io-0/serde_json-1/src/de.rs`;
  await writeFile(built, Buffer.concat([Buffer.from(MODULE), Buffer.from(panicLocation)]));

  const run = (env: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, [PUBLISH, built, published], { env, encoding: "utf8" });
  const naming = run({ ...process.env, CARGO_HOME: cargoHome });
  const elsewhere = run({ ...process.env, CARGO_HOME: join(homedir(), "another-cargo-home") });

  expect({
    naming: naming.status,
    says: naming.stderr.includes("names this machine's cargo home"),
    elsewhere: elsewhere.status,
  }).toEqual({ naming: 1, says: true, elsewhere: 0 });
});
