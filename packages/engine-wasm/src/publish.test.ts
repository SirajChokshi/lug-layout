import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const PUBLISH = fileURLToPath(new URL("./publish.ts", import.meta.url));
const BUILD_OUTPUTS = Array.from({ length: 4 }, (_, build) => `build-${build}.wasm`);
const PUBLISHER_STARTUP_MS = 500;
const MODULE = Uint8Array.from({ length: 1 << 20 }, (_, index) => index % 251);
const OLDER_MODULE = Uint8Array.from({ length: 1 << 10 }, (_, index) => index % 7);

let work = "";

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "engine-wasm-publish-"));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

function publish(built: string, published: string): Promise<number | null> {
  const child = spawn(process.execPath, [PUBLISH, built, published], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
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

    const publishes = outputs.map((output) => publish(output, published));
    await sleep(PUBLISHER_STARTUP_MS);
    await Promise.allSettled(outputs.map(finishBuild));

    expect(await Promise.all(publishes)).toEqual(outputs.map(() => 0));
    expect(await readdir(dist)).toEqual(["brick-layout.wasm"]);
    expect((await readFile(published)).equals(MODULE)).toBe(true);
  },
);
