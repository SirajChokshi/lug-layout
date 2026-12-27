import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const PUBLISH = fileURLToPath(new URL("./publish.ts", import.meta.url));
const BUILD_OUTPUTS = Array.from({ length: 4 }, (_, build) => `build-${build}.wasm`);
const FIFO_POLL_MS = 5;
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

async function openWhenPublisherReads(
  output: string,
  publisher: Publisher,
  signal: AbortSignal,
): Promise<FileHandle> {
  for (;;) {
    signal.throwIfAborted();
    try {
      return await open(output, constants.O_WRONLY | constants.O_NONBLOCK);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENXIO")) throw error;
    }
    const { child, pid } = publisher;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `publisher ${pid} exited with ${child.exitCode ?? child.signalCode} before it waited for its build`,
      );
    }
    await sleep(FIFO_POLL_MS, undefined, { signal });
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
    const held: FileHandle[] = [];
    try {
      for (const [index, output] of outputs.entries()) {
        const publisher = publishers[index];
        if (publisher === undefined) throw new Error(`no publisher for ${output}`);
        held.push(await openWhenPublisherReads(output, publisher, signal));
      }
      const writers = await Promise.all(outputs.map((output) => open(output, "w")));
      await Promise.all(held.map((handle) => handle.close()));
      await Promise.allSettled(
        writers.map(async (writer) => {
          try {
            await writer.writeFile(MODULE);
          } finally {
            await writer.close();
          }
        }),
      );
    } finally {
      await Promise.all(held.map((handle) => handle.close()));
    }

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
