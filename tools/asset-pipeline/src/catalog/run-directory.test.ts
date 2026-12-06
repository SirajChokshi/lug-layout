import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { withRunDirectory } from "./run-directory.ts";
import { scratchOfChild, type ChildEnding } from "./scratch-owner.test-support.ts";

const RUN_DIRECTORY = new URL("./run-directory.ts", import.meta.url).href;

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
