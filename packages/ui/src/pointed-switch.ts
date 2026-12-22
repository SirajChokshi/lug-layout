import {
  useSyncExternalStore,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

type Pointer = "hover" | "focus";

const holders: Record<Pointer, number | null> = { hover: null, focus: null };
const listeners = new Set<() => void>();
let current: number | null = null;
let lead: Pointer = "hover";
let leverHover: number | null = null;
let consoleHover: number | null = null;

function update(): void {
  const next =
    lead === "focus" ? (holders.focus ?? holders.hover) : (holders.hover ?? holders.focus);
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function settleHover(moved: boolean): void {
  holders.hover = consoleHover ?? leverHover;
  if (moved) lead = "hover";
  update();
}

export function forgetPointedSwitch(): void {
  holders.hover = null;
  holders.focus = null;
  leverHover = null;
  consoleHover = null;
  lead = "hover";
  update();
}

let hovering = false;
let hoverX = 0;
let hoverY = 0;
let covered = false;

function coverFrom(target: EventTarget | null): void {
  if (!(target instanceof Element)) {
    covered = false;
    return;
  }
  covered = target.closest(".switch-levers") === null && target.id !== "layout";
}

function trackPointer(event: MouseEvent): void {
  const moved = !hovering || event.clientX !== hoverX || event.clientY !== hoverY;
  hovering = !("pointerType" in event && event.pointerType === "touch");
  hoverX = event.clientX;
  hoverY = event.clientY;
  coverFrom(event.target);
  const target = event.target instanceof Element ? event.target : null;
  const button = hovering ? target?.closest(".play-switch") : null;
  const index = Number(button?.getAttribute("data-switch"));
  consoleHover = button && Number.isInteger(index) ? index : null;
  settleHover(moved || event.type === "pointerdown");
}

function releasePointer(): void {
  hovering = false;
  leverHover = null;
  settleHover(false);
}

if (typeof document !== "undefined") {
  document.addEventListener("pointermove", trackPointer, { capture: true, passive: true });
  document.addEventListener("pointerdown", trackPointer, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", releasePointer);
}

function resampleCover(): void {
  if (!hovering) return;
  const under = document.elementFromPoint(hoverX, hoverY);
  coverFrom(under);
  const button = under?.closest(".play-switch");
  const index = Number(button?.getAttribute("data-switch"));
  consoleHover = button && Number.isInteger(index) ? index : null;
  settleHover(false);
}

function overlaysChanged(records: MutationRecord[]): boolean {
  return records.some((record) => {
    const node = record.target instanceof Element ? record.target : record.target.parentElement;
    return node?.closest(".switch-levers") == null;
  });
}

export function followSwitchHover(): () => void {
  resampleCover();
  const editor = document.querySelector(".editor");
  let watched: Element | null = null;
  const labels = new MutationObserver(resampleCover);
  const watchLabels = (): void => {
    const switches = editor?.querySelector(".play-console-switches") ?? null;
    if (switches === watched) return;
    labels.disconnect();
    watched = switches;
    if (switches) labels.observe(switches, { childList: true, subtree: true, characterData: true });
  };
  const overlays = new MutationObserver((records) => {
    if (!overlaysChanged(records)) return;
    watchLabels();
    resampleCover();
  });
  if (editor) {
    overlays.observe(editor, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "hidden", "style", "open"],
    });
  }
  const resized = new ResizeObserver(resampleCover);
  const consoleNode = editor?.querySelector(".play-console");
  if (consoleNode) resized.observe(consoleNode);
  watchLabels();
  document.addEventListener("scroll", resampleCover, { capture: true, passive: true });
  return () => {
    overlays.disconnect();
    resized.disconnect();
    labels.disconnect();
    document.removeEventListener("scroll", resampleCover, { capture: true });
    forgetPointedSwitch();
  };
}

export function pointerCovered(): boolean {
  return covered;
}

export function pointerSeen(): boolean {
  return hovering;
}

export function pointerX(): number {
  return hoverX;
}

export function pointerY(): number {
  return hoverY;
}

export function hoverLever(index: number | null): void {
  if (leverHover === index) return;
  leverHover = index;
  settleHover(false);
}

function followFocus(element: Element, index: number): void {
  if (element === document.activeElement && element.matches(":focus-visible")) {
    lead = "focus";
    holders.focus = index;
    update();
  }
}

function blurSwitch(index: number): void {
  if (holders.focus !== index) return;
  holders.focus = null;
  if (lead === "focus") lead = "hover";
  update();
}

function pressSwitch(index: number): void {
  if (holders.focus !== index) return;
  holders.focus = null;
  update();
}

export function switchPointer(index: number) {
  return {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      leverHover = index;
      settleHover(false);
    },
    onPointerLeave: () => {
      if (leverHover !== index) return;
      leverHover = null;
      settleHover(false);
    },
    onPointerDown: () => pressSwitch(index),
    onFocus: (event: FocusEvent<Element>) => followFocus(event.currentTarget, index),
    onKeyUp: (event: KeyboardEvent<Element>) => followFocus(event.currentTarget, index),
    onBlur: () => blurSwitch(index),
  };
}

export function consoleSwitchPointer(index: number) {
  return {
    ...switchPointer(index),
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      consoleHover = index;
      settleHover(true);
    },
    onPointerLeave: () => {
      if (consoleHover !== index) return;
      consoleHover = null;
      settleHover(false);
    },
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePointedSwitch(): number | null {
  return useSyncExternalStore(subscribe, () => current);
}
