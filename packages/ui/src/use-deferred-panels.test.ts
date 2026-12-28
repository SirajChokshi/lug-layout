import { LINK_SILENCE_LIMIT_MS } from "@brr/client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDeferredPanels, type DeferredPanels } from "./use-deferred-panels.ts";

const CHUNK_URL = "https://brickrailroad.example/assets/deferred-panels-0a1b2c3d.js";

const chunk = vi.hoisted(() => ({
  attempts: [] as Array<PromiseWithResolvers<Partial<DeferredPanels>>>,
}));

vi.mock("./deferred-panels.ts", () => {
  const next = Promise.withResolvers<Partial<DeferredPanels>>();
  chunk.attempts.push(next);
  return next.promise;
});

beforeEach(() => {
  chunk.attempts.length = 0;
  vi.resetModules();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function attempt(count: number): Promise<PromiseWithResolvers<Partial<DeferredPanels>>> {
  await vi.waitFor(() => expect(chunk.attempts).toHaveLength(count));
  const started = chunk.attempts[count - 1];
  if (!started) throw new Error(`attempt ${count} didn't start`);
  return started;
}

function failed(): Error {
  return new Error("Failed to fetch dynamically imported module");
}

it("offers Try again after a failed load, and asks for a reload when Try again fails too", async () => {
  const { result } = renderHook(() => useDeferredPanels(false, undefined));
  (await attempt(1)).reject(failed());
  await vi.waitFor(() => expect(result.current[0].status).toBe("failed"));

  act(() => result.current[1]());
  expect(result.current[0].status).toBe("loading");
  (await attempt(2)).reject(failed());
  await vi.waitFor(() => expect(result.current[0].status).toBe("reload"));
});

it("downloads the chunk it's told of before importing it, so a download that fails is no import the browser has failed, and Try again imports the panels once the download answers", async () => {
  const download = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Load failed")));
  vi.stubGlobal("fetch", download);
  const { result } = renderHook(() => useDeferredPanels(false, CHUNK_URL));
  await vi.waitFor(() => expect(result.current[0].status).toBe("failed"));
  expect(download).toHaveBeenCalledExactlyOnceWith(CHUNK_URL);
  expect(chunk.attempts).toHaveLength(0);

  download.mockResolvedValueOnce(new Response("export {};"));
  act(() => result.current[1]());
  (await attempt(1)).reject(failed());
  await vi.waitFor(() => expect(result.current[0].status).toBe("reload"));
  expect(download).toHaveBeenCalledTimes(2);
});

it("doesn't import a chunk whose download answers 404", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 404 }))),
  );
  const { result } = renderHook(() => useDeferredPanels(false, CHUNK_URL));
  await vi.waitFor(() => expect(result.current[0].status).toBe("failed"));
  expect(chunk.attempts).toHaveLength(0);
});

it("asks for a reload once a load has been pending for LINK_SILENCE_LIMIT_MS, and keeps asking when it fails after that", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDeferredPanels(false, undefined));
  await act(() => vi.advanceTimersByTimeAsync(LINK_SILENCE_LIMIT_MS - 1));
  expect(result.current[0].status).toBe("loading");
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(result.current[0].status).toBe("reload");

  vi.useRealTimers();
  (await attempt(1)).reject(failed());
  await act(() => Promise.resolve());
  expect(result.current[0].status).toBe("reload");
});

it("requests the panels only once the editor has started, and gives a slow start no part of LINK_SILENCE_LIMIT_MS", async () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(
    ({ starting }) => useDeferredPanels(starting, undefined),
    {
      initialProps: { starting: true },
    },
  );
  await act(() => vi.advanceTimersByTimeAsync(LINK_SILENCE_LIMIT_MS));
  expect(result.current[0].status).toBe("loading");
  expect(chunk.attempts).toHaveLength(0);

  vi.useRealTimers();
  rerender({ starting: false });
  (await attempt(1)).reject(failed());
  await vi.waitFor(() => expect(result.current[0].status).toBe("failed"));

  rerender({ starting: true });
  expect(result.current[0].status).toBe("failed");
  expect(chunk.attempts).toHaveLength(1);
});

it("shows the panels when a load that passed LINK_SILENCE_LIMIT_MS arrives after all", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDeferredPanels(false, undefined));
  await act(() => vi.advanceTimersByTimeAsync(LINK_SILENCE_LIMIT_MS));
  expect(result.current[0].status).toBe("reload");

  vi.useRealTimers();
  (await attempt(1)).resolve({});
  await vi.waitFor(() => expect(result.current[0].status).toBe("loaded"));
});
