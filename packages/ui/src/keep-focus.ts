import { tabStops } from "./tab-stops.ts";

const DIALOG = "[role='dialog'], [role='alertdialog'], dialog";
const REGION = `section, details, form, [role='group'], [role='toolbar'], ${DIALOG}`;

function removalOf(
  focused: Element,
  records: readonly MutationRecord[],
): MutationRecord | undefined {
  return records.find(({ removedNodes }) =>
    [...removedNodes].some((removed) => removed.contains(focused)),
  );
}

function follows(stop: Node, place: Node): boolean {
  const position = place.compareDocumentPosition(stop);
  return (
    (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
    (position & Node.DOCUMENT_POSITION_CONTAINED_BY) === 0
  );
}

function stopsNear({
  target,
  previousSibling,
  nextSibling,
}: MutationRecord): readonly HTMLElement[] {
  if (!(target instanceof Element) || !target.isConnected) return [];
  const region = target.closest<HTMLElement>(REGION);
  if (region === null) return [];
  const stops = tabStops(region);
  const from = (first: number): readonly HTMLElement[] =>
    first < 0 ? stops.toReversed() : [...stops.slice(first), ...stops.slice(0, first).toReversed()];
  if (previousSibling?.isConnected === true) {
    return from(stops.findIndex((stop) => follows(stop, previousSibling)));
  }
  const emptied = nextSibling?.isConnected !== true;
  if (emptied && target.parentElement instanceof HTMLDetailsElement) return stops;
  return from(stops.findIndex((stop) => target.contains(stop) || follows(stop, target)));
}

function playing(shell: Element | null): boolean {
  return shell?.getAttribute("data-shell-mode") === "play";
}

export function keepFocusOnRemoval(
  byPointer: (element: Element) => boolean,
  focusLayout: () => void,
): () => void {
  let focused: Element | null = null;
  let pointing = false;
  let shell: Element | null = null;
  let wasPlaying = false;
  let settling: ReturnType<typeof setTimeout> | undefined;
  const hold = (element: EventTarget | null): void => {
    const kept = element instanceof Element && element !== document.body && !pointing;
    focused = kept ? element : null;
    shell = focused?.closest("[data-shell-mode]") ?? null;
    wasPlaying = playing(shell);
  };
  const onFocus = (event: FocusEvent): void => hold(event.target);
  const onKey = (): void => {
    if (!pointing) return;
    pointing = false;
    hold(document.activeElement);
  };
  const onBlur = (): void => {
    const left = focused;
    queueMicrotask(() => {
      if (focused === left && left?.isConnected === true && document.activeElement !== left) {
        focused = null;
      }
    });
  };
  const onPress = (): void => {
    pointing = true;
    focused = null;
  };
  const settle = (removal: MutationRecord, switched: boolean): void => {
    if (document.activeElement !== document.body) return;
    if (switched) {
      focusLayout();
      return;
    }
    for (const stop of stopsNear(removal)) {
      stop.focus();
      if (document.activeElement === stop) return;
    }
    const { target } = removal;
    const dialog = target instanceof Element ? target.closest<HTMLElement>(DIALOG) : null;
    if (dialog?.isConnected === true) dialog.focus();
    else focusLayout();
  };
  const observer = new MutationObserver((records) => {
    if (focused === null) return;
    if (focused.isConnected) {
      wasPlaying = playing(shell);
      return;
    }
    const removal = byPointer(focused) ? undefined : removalOf(focused, records);
    focused = null;
    if (removal !== undefined)
      settling = setTimeout(settle, 0, removal, playing(shell) !== wasPlaying);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("focusout", onBlur, true);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onPress, true);
  return () => {
    observer.disconnect();
    clearTimeout(settling);
    document.removeEventListener("focusin", onFocus, true);
    document.removeEventListener("focusout", onBlur, true);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPress, true);
  };
}
