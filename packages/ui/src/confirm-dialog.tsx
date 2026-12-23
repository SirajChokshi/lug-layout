import { useEffect, useId, useRef, useSyncExternalStore, type RefObject } from "react";
import { useDialogFocus } from "./use-dialog-focus.ts";

export interface ConfirmRequest {
  readonly title: string;
  readonly detail: string;
  readonly action: string;
}

interface Pending extends ConfirmRequest {
  readonly answer: (confirmed: boolean) => void;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

export function askToConfirm(request: ConfirmRequest): Promise<boolean> {
  pending?.answer(false);
  return new Promise((resolve) => {
    const asked: Pending = {
      ...request,
      answer: (confirmed) => {
        if (pending !== asked) return;
        pending = null;
        changed();
        resolve(confirmed);
      },
    };
    pending = asked;
    changed();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): Pending | null {
  return pending;
}

function swallowHeld(key: string): void {
  const release = (): void => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", release);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== key) return;
    if (!event.repeat) {
      release();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === key) release();
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", release);
}

function useModalHold(
  asked: Pending,
  dialog: RefObject<HTMLElement | null>,
  cancel: RefObject<HTMLButtonElement | null>,
): void {
  useEffect(() => {
    const root = dialog.current;
    if (!root) return;
    let held: string | null = null;
    const onKeyDown = (event: KeyboardEvent): void => {
      held = event.key;
      if (event.key === "Tab") return;
      event.stopImmediatePropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        if (!event.repeat) asked.answer(false);
        return;
      }
      const target = event.target;
      const activates =
        (event.key === "Enter" || event.key === " ") &&
        target instanceof HTMLButtonElement &&
        root.contains(target);
      if (!activates || event.repeat) event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === held) held = null;
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (event.target instanceof Node && !root.contains(event.target)) cancel.current?.focus();
    };
    const refuseDrop = (event: DragEvent): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("dragover", refuseDrop, true);
    window.addEventListener("drop", refuseDrop, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("dragover", refuseDrop, true);
      window.removeEventListener("drop", refuseDrop, true);
      if (held !== null) swallowHeld(held);
    };
  }, [asked, dialog, cancel]);
}

function ConfirmDialog({ asked }: { readonly asked: Pending }) {
  const titleId = useId();
  const detailId = useId();
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useModalHold(asked, dialog, cancel);
  useDialogFocus(dialog, cancel, true);
  return (
    <div
      className="overlay"
      onPointerDown={(event) => event.target === event.currentTarget && asked.answer(false)}
    >
      <section
        ref={dialog}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detailId}
        tabIndex={-1}
      >
        <h2 id={titleId}>{asked.title}</h2>
        <p id={detailId}>{asked.detail}</p>
        <div className="confirm-actions">
          <button ref={cancel} type="button" onClick={() => asked.answer(false)}>
            Cancel
          </button>
          <button type="button" className="button-danger" onClick={() => asked.answer(true)}>
            {asked.action}
          </button>
        </div>
      </section>
    </div>
  );
}

export function isConfirming(): boolean {
  return pending !== null;
}

export function useConfirming(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot) !== null;
}

export function ConfirmHost() {
  const asked = useSyncExternalStore(subscribe, snapshot, snapshot);
  return asked === null ? null : <ConfirmDialog asked={asked} />;
}
