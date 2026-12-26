import type { KeyboardEvent } from "react";
import { focusedByPointer } from "./use-editor-input.ts";

const STEPS: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

export function radioTabIndex(checked: boolean, noneChecked: boolean, index: number): 0 | -1 {
  return checked || (noneChecked && index === 0) ? 0 : -1;
}

export function stepRadio(
  event: KeyboardEvent<HTMLElement>,
  choose: (next: HTMLButtonElement) => void = (next) => next.click(),
): void {
  const by = STEPS[event.key];
  if (by === undefined || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const radios = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
  ];
  const at = radios.findIndex((radio) => radio === event.target);
  const from = radios[at];
  const next = radios[(at + by + radios.length) % radios.length];
  if (from === undefined || next === undefined || focusedByPointer(from)) return;
  event.preventDefault();
  next.focus();
  if (next.getAttribute("aria-checked") !== "true") choose(next);
}
