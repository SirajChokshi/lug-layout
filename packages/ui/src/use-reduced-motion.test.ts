import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setAccessibilityPreferences } from "./accessibility-display.ts";
import { useReducedMotion } from "./use-reduced-motion.ts";

afterEach(() => {
  cleanup();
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

it("tells the camera the system's reduced motion setting and the builder's saved choice, until the editor unmounts", () => {
  const setting = new MotionSetting(true);
  const contrast = new MotionSetting(false);
  vi.stubGlobal("matchMedia", (query: string) =>
    query === "(prefers-reduced-motion: reduce)" ? setting : contrast,
  );
  const heard: boolean[] = [];
  const camera = { setReducedMotion: (reduced: boolean) => void heard.push(reduced) };

  const { unmount } = renderHook(() => useReducedMotion(camera));
  setting.turn(false);
  setting.turn(true);
  act(() => setAccessibilityPreferences({ text: "system", contrast: "system", motion: "off" }));
  setting.turn(false);
  act(() => setAccessibilityPreferences({ text: "system", contrast: "system", motion: "on" }));
  const saved = window.localStorage.getItem("brr.accessibility");
  act(() => setAccessibilityPreferences({ text: "system", contrast: "system", motion: "system" }));
  unmount();
  setting.turn(true);

  expect({ heard, saved: saved === null ? null : JSON.parse(saved) }).toEqual({
    heard: [true, false, true, false, true, false],
    saved: { text: "system", contrast: "system", motion: "on" },
  });
  expect(window.localStorage.getItem("brr.accessibility")).toBeNull();
  vi.unstubAllGlobals();
});
