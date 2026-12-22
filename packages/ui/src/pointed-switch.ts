import { useSyncExternalStore, type FocusEvent, type PointerEvent } from "react";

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

export function switchPointer(index: number) {
  return {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "touch") point("hover", index, index);
    },
    onPointerLeave: () => point("hover", null, index),
    onPointerDown: () => point("focus", null, index),
    onFocus: (event: FocusEvent<Element>) => {
      if (event.currentTarget.matches(":focus-visible")) point("focus", index, index);
    },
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
