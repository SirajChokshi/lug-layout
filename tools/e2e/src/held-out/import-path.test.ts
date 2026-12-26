import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { cachingFetch } from "./import-path.ts";

const UNPINNED = "https://raw.githubusercontent.com/a/b/c/ldraw/parts/in-no-pinned-closure.dat";

async function emptyDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "brr-held-out-fetch-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

it("asks again for a part file the library refuses for now, keeps the answer, and never asks for it twice", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] }).setTimerTickMode("nextTimerAsync");
  onTestFinished(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const answers = [503, 429, 200];
  const asked = vi.fn<() => Promise<Response>>(
    async () => new Response("0 part", { status: answers.shift() ?? 500 }),
  );
  vi.stubGlobal("fetch", asked);
  const fetchUrl = cachingFetch(await emptyDirectory());

  const first = await (await fetchUrl(UNPINNED)).text();
  const again = await (await fetchUrl(UNPINNED)).text();

  expect({ first, again, asked: asked.mock.calls.length }).toEqual({
    first: "0 part",
    again: "0 part",
    asked: 3,
  });
});
