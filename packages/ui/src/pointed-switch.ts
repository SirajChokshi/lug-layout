import { useSyncExternalStore, type FocusEvent, type KeyboardEvent } from "react";

type Pointer = "hover" | "focus";

const holders: Record<Pointer, number | null> = { hover: null, focus: null };
const listeners = new Set<() => void>();
let current: number | null = null;

function update(): void {
  const next = holders.hover ?? holders.focus;
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function point(at: Pointer, index: number | null, from: number): void {
  if (index === null && holders[at] !== from) return;
  holders[at] = index;
  update();
}

export function forgetPointedSwitch(): void {
  holders.hover = null;
  holders.focus = null;
  update();
}

const SWITCH_CONTROLS = ".switch-lever, .play-switch";
let hovering = false;
let hoverX = 0;
let hoverY = 0;

function trackPointer(event: MouseEvent): void {
  hovering = !("pointerType" in event && event.pointerType === "touch");
  hoverX = event.clientX;
  hoverY = event.clientY;
}

function releasePointer(): void {
  hovering = false;
}

function switchUnderPointer(): number | null {
  if (!hovering) return null;
  const control = document.elementFromPoint(hoverX, hoverY)?.closest(SWITCH_CONTROLS);
  if (!(control instanceof Element)) return null;
  const index = Number(control.getAttribute("data-switch"));
  return Number.isInteger(index) ? index : null;
}

export function followSwitchHover(): () => void {
  document.addEventListener("pointermove", trackPointer, { capture: true, passive: true });
  document.addEventListener("pointerdown", trackPointer, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", releasePointer);
  return () => {
    document.removeEventListener("pointermove", trackPointer, { capture: true });
    document.removeEventListener("pointerdown", trackPointer, { capture: true });
    document.documentElement.removeEventListener("pointerleave", releasePointer);
    releasePointer();
    forgetPointedSwitch();
  };
}

export function syncSwitchHover(): void {
  const next = switchUnderPointer();
  if (holders.hover === next) return;
  holders.hover = next;
  update();
}

function followFocus(element: Element, index: number): void {
  if (element === document.activeElement && element.matches(":focus-visible")) {
    point("focus", index, index);
  }
}

export function switchPointer(index: number) {
  return {
    onPointerDown: () => point("focus", null, index),
    onFocus: (event: FocusEvent<Element>) => followFocus(event.currentTarget, index),
    onKeyUp: (event: KeyboardEvent<Element>) => followFocus(event.currentTarget, index),
    onBlur: () => point("focus", null, index),
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePointedSwitch(): number | null {
  return useSyncExternalStore(subscribe, () => current);
}
