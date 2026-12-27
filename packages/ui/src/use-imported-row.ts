import type { ItemUse } from "@brr/client";
import { useEffect, useRef, useState, type RefObject } from "react";

const MARKED_MS = 2_500;
const ROW_WAIT_MS = 2_000;
const HAND_ON_LIST_MS = 1_500;
const ROW_MARGIN_PX = 8;
const HAND_EVENTS = ["wheel", "pointerdown", "touchmove", "keydown"] as const;
const LISTENING = { capture: true, passive: true } as const;

function rowOf(list: HTMLElement, item: string): HTMLElement | null {
  const button = list.querySelector<HTMLElement>(`[data-item="${CSS.escape(item)}"]`);
  return button !== null && button.offsetParent !== null ? button : null;
}

function bringIntoView(list: HTMLElement, row: HTMLElement): void {
  const view = list.getBoundingClientRect();
  const at = row.getBoundingClientRect();
  const above = at.top - view.top - ROW_MARGIN_PX;
  const below = at.bottom - view.bottom + ROW_MARGIN_PX;
  if (above < 0) list.scrollTop += above;
  else if (below > 0) list.scrollTop += below;
}

export function useImportedRow(
  landed: ItemUse | null,
  listRef: RefObject<HTMLElement | null>,
): string | null {
  const [marked, setMarked] = useState<string | null>(null);
  const handAt = useRef(Number.NEGATIVE_INFINITY);
  const earlier = useRef(landed);
  useEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const noteHand = (): void => {
      handAt.current = performance.now();
    };
    for (const event of HAND_EVENTS) list.addEventListener(event, noteHand, LISTENING);
    return () => {
      for (const event of HAND_EVENTS) list.removeEventListener(event, noteHand, LISTENING);
    };
  }, [listRef]);
  useEffect(() => {
    if (landed === null || landed === earlier.current) return;
    const { item } = landed;
    const until = performance.now() + ROW_WAIT_MS;
    let frame = 0;
    let unmark: ReturnType<typeof setTimeout> | undefined;
    const reveal = (): void => {
      const list = listRef.current;
      const row = list === null ? null : rowOf(list, item);
      if (list === null || row === null) {
        if (performance.now() < until) frame = requestAnimationFrame(reveal);
        return;
      }
      if (performance.now() - handAt.current > HAND_ON_LIST_MS) bringIntoView(list, row);
      setMarked(item);
      unmark = setTimeout(() => setMarked(null), MARKED_MS);
    };
    frame = requestAnimationFrame(reveal);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(unmark);
      setMarked(null);
    };
  }, [landed, listRef]);
  return marked;
}
