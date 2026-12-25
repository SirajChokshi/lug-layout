import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useReducedMotion } from "./use-reduced-motion.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

class MotionSetting extends EventTarget {
  matches: boolean;

  constructor(reduced: boolean) {
    super();
    this.matches = reduced;
  }

  turn(reduced: boolean): void {
    this.matches = reduced;
    this.dispatchEvent(new Event("change"));
  }
}

it("tells the camera the system's reduced motion setting at the start and each time it changes, until the editor unmounts", () => {
  const setting = new MotionSetting(true);
  const asked: string[] = [];
  vi.stubGlobal("matchMedia", (query: string) => {
    asked.push(query);
    return setting;
  });
  const heard: boolean[] = [];
  const camera = { setReducedMotion: (reduced: boolean) => void heard.push(reduced) };

  const { unmount } = renderHook(() => useReducedMotion(camera));
  setting.turn(false);
  setting.turn(true);
  unmount();
  setting.turn(false);

  expect({ asked, heard }).toEqual({
    asked: ["(prefers-reduced-motion: reduce)"],
    heard: [true, false, true],
  });
});
