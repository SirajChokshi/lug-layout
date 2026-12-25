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

function heldByOpenDialog(opener: Element | null): boolean {
  const open = document.querySelector("[aria-modal='true']");
  return open !== null && !open.contains(opener);
}

function returnFocus(opener: Element | null): void {
  if (heldByOpenDialog(opener)) return;
  if (
    opener instanceof HTMLElement &&
    opener.isConnected &&
    opener !== document.body &&
    !focusedByPointer(opener)
  ) {
    opener.focus({ preventScroll: true });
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
      if (event.key !== "Tab" || event.defaultPrevented) return;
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
      returnFocus(opener);
    };
  }, [dialog, initial, opener]);
}
