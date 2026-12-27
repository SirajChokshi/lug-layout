import { useSyncExternalStore } from "react";

export const ACCESSIBILITY_STORAGE_KEY = "brr.accessibility";

export type TextSize = "system" | "standard" | "large" | "extra-large";
export type AccessibilityChoice = "system" | "on" | "off";

export interface AccessibilityPreferences {
  readonly text: TextSize;
  readonly contrast: AccessibilityChoice;
  readonly motion: AccessibilityChoice;
}

export interface AccessibilityDisplay {
  readonly preferences: AccessibilityPreferences;
  readonly textScale: number;
  readonly highContrast: boolean;
  readonly reducedMotion: boolean;
  readonly systemTextScale: number;
  readonly systemHighContrast: boolean;
  readonly systemReducedMotion: boolean;
  readonly saved: boolean;
}

const DEFAULTS: AccessibilityPreferences = {
  text: "system",
  contrast: "system",
  motion: "system",
};

const TEXT_SIZES: ReadonlyArray<TextSize> = ["system", "standard", "large", "extra-large"];
const CHOICES: ReadonlyArray<AccessibilityChoice> = ["system", "on", "off"];
const DEFAULT_FONT_PX = 16;
const MAX_SYSTEM_TEXT_SCALE = 2;

function readPreferences(): AccessibilityPreferences {
  try {
    const raw = window.localStorage.getItem(ACCESSIBILITY_STORAGE_KEY);
    if (raw === null) return DEFAULTS;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULTS;
    const text = Reflect.get(value, "text");
    const contrast = Reflect.get(value, "contrast");
    const motion = Reflect.get(value, "motion");
    return {
      text: TEXT_SIZES.find((size) => size === text) ?? DEFAULTS.text,
      contrast: CHOICES.find((choice) => choice === contrast) ?? DEFAULTS.contrast,
      motion: CHOICES.find((choice) => choice === motion) ?? DEFAULTS.motion,
    };
  } catch {
    return DEFAULTS;
  }
}

function matches(query: string): boolean {
  return window.matchMedia(query).matches;
}

function systemTextScale(): number {
  const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  if (!Number.isFinite(size)) return 1;
  return Math.min(MAX_SYSTEM_TEXT_SCALE, Math.max(1, size / DEFAULT_FONT_PX));
}

function textScale(text: TextSize, system: number): number {
  switch (text) {
    case "system":
      return system;
    case "standard":
      return 1;
    case "large":
      return 1.25;
    case "extra-large":
      return 1.5;
    default: {
      const unhandled: never = text;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

function enabled(choice: AccessibilityChoice, system: boolean): boolean {
  switch (choice) {
    case "system":
      return system;
    case "on":
      return true;
    case "off":
      return false;
    default: {
      const unhandled: never = choice;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

const INITIAL: AccessibilityDisplay = {
  preferences: DEFAULTS,
  textScale: 1,
  highContrast: false,
  reducedMotion: false,
  systemTextScale: 1,
  systemHighContrast: false,
  systemReducedMotion: false,
  saved: true,
};

let current = INITIAL;
let started = false;
const listeners = new Set<() => void>();

function apply(preferences: AccessibilityPreferences, saved: boolean): void {
  const systemScale = systemTextScale();
  const systemHighContrast =
    matches("(prefers-contrast: more)") || matches("(forced-colors: active)");
  const systemReducedMotion = matches("(prefers-reduced-motion: reduce)");
  const scale = textScale(preferences.text, systemScale);
  const highContrast = enabled(preferences.contrast, systemHighContrast);
  const reducedMotion = enabled(preferences.motion, systemReducedMotion);
  const html = document.documentElement;
  if (scale > 1) {
    html.setAttribute("data-text-size", "large");
    html.style.setProperty("--text-scale", String(scale));
  } else {
    html.removeAttribute("data-text-size");
    html.style.removeProperty("--text-scale");
  }
  html.setAttribute("data-contrast", highContrast ? "high" : "standard");
  html.setAttribute("data-motion", reducedMotion ? "reduced" : "standard");
  current = {
    preferences,
    textScale: scale,
    highContrast,
    reducedMotion,
    systemTextScale: systemScale,
    systemHighContrast,
    systemReducedMotion,
    saved,
  };
  for (const listener of listeners) listener();
}

export function startAccessibilityDisplay(): void {
  if (started) return;
  started = true;
  const refresh = (): void => apply(current.preferences, current.saved);
  for (const query of [
    "(prefers-contrast: more)",
    "(forced-colors: active)",
    "(prefers-reduced-motion: reduce)",
  ]) {
    window.matchMedia(query).addEventListener("change", refresh);
  }
  window.addEventListener("storage", (event) => {
    if (event.key === ACCESSIBILITY_STORAGE_KEY || event.key === null) {
      apply(readPreferences(), true);
    }
  });
  window.addEventListener("focus", () => {
    if (systemTextScale() !== current.systemTextScale) refresh();
  });
  apply(readPreferences(), true);
}

export function setAccessibilityPreferences(preferences: AccessibilityPreferences): void {
  startAccessibilityDisplay();
  let saved = true;
  try {
    if (
      preferences.text === "system" &&
      preferences.contrast === "system" &&
      preferences.motion === "system"
    ) {
      window.localStorage.removeItem(ACCESSIBILITY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ACCESSIBILITY_STORAGE_KEY, JSON.stringify(preferences));
    }
  } catch {
    saved = false;
  }
  apply(preferences, saved);
}

export function subscribeAccessibilityDisplay(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function accessibilityDisplay(): AccessibilityDisplay {
  return current;
}

export function useAccessibilityDisplay(): AccessibilityDisplay {
  return useSyncExternalStore(subscribeAccessibilityDisplay, accessibilityDisplay);
}
