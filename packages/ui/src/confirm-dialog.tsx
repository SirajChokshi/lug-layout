import { useId, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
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

function ConfirmDialog({ asked }: { readonly asked: Pending }) {
  const titleId = useId();
  const detailId = useId();
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useDialogFocus(dialog, cancel);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    asked.answer(false);
  };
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
        onKeyDown={onKeyDown}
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

export function useConfirming(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot) !== null;
}

export function ConfirmHost() {
  const asked = useSyncExternalStore(subscribe, snapshot, snapshot);
  return asked === null ? null : <ConfirmDialog asked={asked} />;
}
