import { useEffect, useState, type RefObject } from "react";
import { focusLayout, focusedByPointer } from "./use-editor-input.ts";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function tabStops(root: HTMLElement): ReadonlyArray<HTMLElement> {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => element.closest("[hidden], [inert]") === null,
  );
}

function topmostDialog(): Element | undefined {
  return [...document.querySelectorAll('[aria-modal="true"]')].at(-1);
}

function returnFocus(opener: Element | null, closed: HTMLElement | null): void {
  const usable = opener instanceof HTMLElement && opener.isConnected && opener !== document.body;
  if (usable && (!focusedByPointer(opener) || (closed && opener.closest('[aria-modal="true"]')))) {
    opener.focus({ preventScroll: true });
    return;
  }
  const under = closed
    ? [...document.querySelectorAll('[aria-modal="true"]')].filter((open) => open !== closed).at(-1)
    : undefined;
  if (under instanceof HTMLElement) {
    under.focus({ preventScroll: true });
    return;
  }
  focusLayout();
}

export function useDialogFocus(
  dialog: RefObject<HTMLElement | null>,
  initial: RefObject<HTMLElement | null> | null = null,
  overDialogs = false,
): void {
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const root = dialog.current;
    if (!root) return;
    if (!root.contains(document.activeElement)) (initial?.current ?? root).focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab" || event.defaultPrevented || topmostDialog() !== root) return;
      const stops = tabStops(root);
      const first = stops[0];
      const last = stops.at(-1);
      const active = document.activeElement;
      const inside = active instanceof Node && root.contains(active);
      if (!first || !last) {
        event.preventDefault();
        root.focus();
        return;
      }
      if (event.shiftKey && (!inside || active === first || active === root)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      returnFocus(opener, overDialogs ? root : null);
    };
  }, [dialog, initial, opener, overDialogs]);
}
