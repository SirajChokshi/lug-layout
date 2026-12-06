import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { replaceDirectory, withRunDirectory } from "./run-directory.ts";
import { scratchOfChild, type ChildEnding } from "./scratch-owner.test-support.ts";

const RUN_DIRECTORY = new URL("./run-directory.ts", import.meta.url).href;
const INIT_PID = 1;
const ASSEMBLED_FILE = "index.json";
const ASSEMBLED_TEXT = "{}";

function signalRefused(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

function runOfChild(prefix: string, ending: ChildEnding) {
  return scratchOfChild(
    [
      `import { withRunDirectory } from ${JSON.stringify(RUN_DIRECTORY)};`,
      "let directory = '';",
      `const run = withRunDirectory(${JSON.stringify(prefix)}, (made) => { directory = made; return new Promise(() => undefined); });`,
      "while (directory === '') await new Promise((resolve) => setTimeout(resolve, 5));",
    ].join("\n"),
    "directory",
    ending,
  );
}

it("removes the build directory of a run that was killed and the old shared one, keeps a running run's, and removes its own when done", async () => {
  const parent = await mkdtemp(join(tmpdir(), "run-directory-"));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const prefix = join(parent, "build-");
  const running = await runOfChild(prefix, "running");
  cleanups.push(() => running.stop());
  const killed = await runOfChild(prefix, "killed");
  await mkdir(join(parent, "build"));
  const before = (await readdir(parent)).toSorted();

  const during = await withRunDirectory(prefix, async (own) => ({
    own: basename(own),
    entries: (await readdir(parent)).toSorted(),
  }));

  expect({
    before,
    during: during.entries,
    after: await readdir(parent),
  }).toEqual({
    before: ["build", basename(killed.path), basename(running.path)].toSorted(),
    during: [during.own, basename(running.path)].toSorted(),
    after: [basename(running.path)],
  });
});

function assemblyOfChild(out: string, ending: ChildEnding) {
  return scratchOfChild(
    [
      `import { replaceDirectory } from ${JSON.stringify(RUN_DIRECTORY)};`,
      "let staging = '';",
      `const assembly = replaceDirectory(${JSON.stringify(out)}, (made) => { staging = made; return new Promise(() => undefined); });`,
      "while (staging === '') await new Promise((resolve) => setTimeout(resolve, 5));",
    ].join("\n"),
    "staging",
    ending,
  );
}

it("removes the staging of an assembly that was killed while filling, keeps a running assembly's, and leaves the output in place of its own", async () => {
  const parent = await mkdtemp(join(tmpdir(), "run-directory-"));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const out = join(parent, "records");
  const running = await assemblyOfChild(out, "running");
  cleanups.push(() => running.stop());
  const killed = await assemblyOfChild(out, "killed");
  const before = (await readdir(parent)).toSorted();

  const during = await replaceDirectory(out, async (own) => {
    await writeFile(join(own, ASSEMBLED_FILE), ASSEMBLED_TEXT);
    return { own: basename(own), entries: (await readdir(parent)).toSorted() };
  });

  expect({
    before,
    during: during.entries,
    after: (await readdir(parent)).toSorted(),
    assembled: await readFile(join(out, ASSEMBLED_FILE), "utf8"),
  }).toEqual({
    before: [basename(killed.path), basename(running.path)].toSorted(),
    during: [during.own, basename(running.path)].toSorted(),
    after: [basename(out), basename(running.path)].toSorted(),
    assembled: ASSEMBLED_TEXT,
  });
});

it.runIf(signalRefused(INIT_PID))(
  "keeps a build directory whose owner is alive but refuses this process's signal",
  async () => {
    const parent = await mkdtemp(join(tmpdir(), "run-directory-"));
    cleanups.push(() => rm(parent, { recursive: true, force: true }));
    const refused = `build-${INIT_PID}-unsignalled`;
    await mkdir(join(parent, refused));

    await withRunDirectory(join(parent, "build-"), async () => undefined);

    expect(await readdir(parent)).toEqual([refused]);
  },
);
