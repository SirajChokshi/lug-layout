import { afterEach, expect, it, vi } from "vitest";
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

afterEach(() => vi.unstubAllGlobals());

it("lets another set be picked after a download breaks off partway, saying it can be tried again, and marks the set's loading pick failed", async () => {
  const picks: Array<readonly [string, string | number]> = [];
  const placer = new OmrSetPlacer({
    snapshot: () => ({ catalog: [] }),
    keyboardPickNow: () => false,
    loadingPick: (name: string) => {
      picks.push(["loading", name]);
      return 7;
    },
    failLoadingPick: (pick: number) => {
      picks.push(["failed", pick]);
    },
  } as unknown as ConstructorParameters<typeof OmrSetPlacer>[0]);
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
