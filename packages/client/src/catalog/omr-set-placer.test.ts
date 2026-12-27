import type { ILinkProgress } from "@brr/catalog";
import { watchedFetch } from "@brr/catalog/link-progress";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { OmrSetPlacer } from "./omr-set-placer.ts";
import type { OmrModelView, OmrSetView } from "./omr-set-index.ts";

const MODEL = {
  file: "a-set.mpd",
  item: "omr:a-set",
  url: "https://models.test/a-set.mpd",
  bytes: 4,
  sha256: "0".repeat(64),
  variant: null,
} as unknown as OmrModelView;
const SET = { number: "1-1", name: "A set", models: [MODEL] } as unknown as OmrSetView;

const EDITOR = {
  snapshot: () => ({ catalog: [] }),
  keyboardPickNow: () => false,
  loadingPick: () => 0,
  failLoadingPick: () => undefined,
} as unknown as ConstructorParameters<typeof OmrSetPlacer>[1];
const SILENCE_LIMIT_MS = 55_000;

afterEach(() => vi.unstubAllGlobals());

it("lets another set be picked after a download breaks off partway, saying it can be tried again, and marks the set's loading pick failed", async () => {
  const picks: Array<readonly [string, string | number]> = [];
  const placer = new OmrSetPlacer((url) => fetch(url), {
    ...EDITOR,
    loadingPick: (name: string) => {
      picks.push(["loading", name]);
      return 7;
    },
    failLoadingPick: (pick: number) => {
      picks.push(["failed", pick]);
    },
  } as unknown as ConstructorParameters<typeof OmrSetPlacer>[1]);
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(1));
            controller.error(new TypeError("network lost"));
          },
        }),
      ),
  );

  expect(await placer.place(SET, MODEL)).toBe(false);
  expect(placer.view()).toEqual({
    pending: null,
    refused: {
      file: MODEL.file,
      reason: "its LDraw model couldn't be downloaded: network lost",
      transient: true,
    },
  });
  expect(picks).toEqual([
    ["loading", "1-1 A set"],
    ["failed", 7],
  ]);
});

it("gives up on a set whose download gets no answer for 55 s, saying it can be tried again, and takes the next pick", async () => {
  onTestFinished(() => void vi.useRealTimers());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const silentSince = performance.now();
  const link: ILinkProgress = {
    markProgress: () => undefined,
    silenceMs: () => performance.now() - silentSince,
  };
  const asked: string[] = [];
  const neverAnswered = watchedFetch((url) => {
    asked.push(url);
    return new Promise<Response>(() => undefined);
  }, link);
  const placer = new OmrSetPlacer(neverAnswered, EDITOR);

  const picked = placer.place(SET, MODEL);
  await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
  const waiting = placer.view();
  const pickedMeanwhile = await placer.place(SET, MODEL);
  await vi.advanceTimersByTimeAsync(1);
  const givenUp = { placed: await picked, view: placer.view() };
  void placer.place(SET, MODEL);

  expect({ waiting, pickedMeanwhile, givenUp, asked }).toEqual({
    waiting: { pending: MODEL.file, refused: null },
    pickedMeanwhile: false,
    givenUp: {
      placed: false,
      view: {
        pending: null,
        refused: {
          file: MODEL.file,
          reason:
            "its LDraw model couldn't be downloaded: the download stopped; check your connection and try again",
          transient: true,
        },
      },
    },
    asked: [MODEL.url, MODEL.url],
  });
});
