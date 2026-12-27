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

function keepFocusIn(dialog: HTMLElement, opener: HTMLElement): void {
  const stop = (): void => {
    observer.disconnect();
    document.removeEventListener("focusin", stop, true);
  };
  const observer = new MutationObserver(() => {
    if (!dialog.isConnected) {
      stop();
      return;
    }
    if (opener.isConnected) return;
    stop();
    const active = document.activeElement;
    if (active === null || active === document.body) dialog.focus({ preventScroll: true });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("focusin", stop, true);
}

function returnFocus(opener: Element | null, closed: HTMLElement): void {
  const under = [...document.querySelectorAll('[aria-modal="true"]')]
    .filter((open) => open !== closed)
    .at(-1);
  if (under !== undefined && !under.contains(opener) && under.contains(document.activeElement))
    return;
  const usable = opener instanceof HTMLElement && opener.isConnected && opener !== document.body;
  if (usable && (!focusedByPointer(opener) || under?.contains(opener) === true)) {
    opener.focus({ preventScroll: true });
    if (under instanceof HTMLElement && under.contains(opener)) keepFocusIn(under, opener);
    return;
  }
  if (under instanceof HTMLElement) {
    under.focus({ preventScroll: true });
    return;
  }
  focusLayout();
}

export function useDialogFocus(
  dialog: RefObject<HTMLElement | null>,
  initial: RefObject<HTMLElement | null> | null = null,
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
      returnFocus(opener, root);
    };
  }, [dialog, initial, opener]);
}
