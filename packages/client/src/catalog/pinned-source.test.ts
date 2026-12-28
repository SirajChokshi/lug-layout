import { afterEach, expect, it, vi } from "vitest";
import { pinnedSourceBytes } from "./pinned-source.ts";

afterEach(() => vi.unstubAllGlobals());

it("a pinned source cut off mid-body is refused with the reason instead of throwing", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(100));
            controller.error(new TypeError("network error"));
          },
        }),
      ),
  );
  await expect(
    pinnedSourceBytes(
      {
        model: "crocodile",
        file: "10277-1.mpd",
        url: "https://sets.test/10277-1.mpd",
        sha256: "0".repeat(64),
      },
      (url) => fetch(url),
    ),
  ).resolves.toEqual({
    reason: "its LDraw file couldn't be downloaded: the connection failed; check it and try again",
    transient: true,
  });
});
