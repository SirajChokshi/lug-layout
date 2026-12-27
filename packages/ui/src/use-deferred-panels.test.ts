import { LINK_SILENCE_LIMIT_MS } from "@brr/client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDeferredPanels, type DeferredPanels } from "./use-deferred-panels.ts";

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
  const { result } = renderHook(() => useDeferredPanels(false));
  (await attempt(1)).reject(failed());
  await vi.waitFor(() => expect(result.current[0].status).toBe("failed"));

  act(() => result.current[1]());
  expect(result.current[0].status).toBe("loading");
  (await attempt(2)).reject(failed());
  await vi.waitFor(() => expect(result.current[0].status).toBe("reload"));
});

it("asks for a reload once a load has been pending for LINK_SILENCE_LIMIT_MS, and keeps asking when it fails after that", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDeferredPanels(false));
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
  const { result, rerender } = renderHook(({ starting }) => useDeferredPanels(starting), {
    initialProps: { starting: true },
  });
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
  const { result } = renderHook(() => useDeferredPanels(false));
  await act(() => vi.advanceTimersByTimeAsync(LINK_SILENCE_LIMIT_MS));
  expect(result.current[0].status).toBe("reload");

  vi.useRealTimers();
  (await attempt(1)).resolve({});
  await vi.waitFor(() => expect(result.current[0].status).toBe("loaded"));
});
