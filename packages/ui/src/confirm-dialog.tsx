import type { ConfirmRequest, IConfirmations } from "@brr/client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useDialogFocus } from "./use-dialog-focus.ts";

export const ConfirmationsContext = createContext<IConfirmations | null>(null);

export function useConfirmations(): IConfirmations {
  const confirmations = useContext(ConfirmationsContext);
  if (confirmations === null) throw new Error("ConfirmationsContext is not provided");
  return confirmations;
}

function useModalHold(
  confirmations: IConfirmations,
  dialog: RefObject<HTMLElement | null>,
  cancel: RefObject<HTMLButtonElement | null>,
): void {
  useLayoutEffect(() => {
    const root = dialog.current;
    if (!root) return;
    return confirmations.hold(root, () => cancel.current?.focus());
  }, [confirmations, dialog, cancel]);
}

function ConfirmDialog({
  confirmations,
  asked,
}: {
  readonly confirmations: IConfirmations;
  readonly asked: ConfirmRequest;
}) {
  const titleId = useId();
  const detailId = useId();
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pressedBackdrop = useRef(false);
  useModalHold(confirmations, dialog, cancel);
  useDialogFocus(dialog, cancel);
  return (
    <div
      className="overlay"
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onPointerUp={(event) => {
        pressedBackdrop.current =
          pressedBackdrop.current &&
          document.elementFromPoint(event.clientX, event.clientY) === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget && event.detail < 2)
          confirmations.answer(false);
        pressedBackdrop.current = false;
      }}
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
          <button
            ref={cancel}
            type="button"
            onClick={(event) => event.detail < 2 && confirmations.answer(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button-danger"
            onClick={(event) => event.detail < 2 && confirmations.answer(true)}
          >
            {asked.action}
          </button>
        </div>
      </section>
    </div>
  );
}

function usePending(confirmations: IConfirmations): ConfirmRequest | null {
  const subscribe = useCallback(
    (listener: () => void) => confirmations.subscribe(listener),
    [confirmations],
  );
  const pending = useCallback(() => confirmations.pending(), [confirmations]);
  return useSyncExternalStore(subscribe, pending, pending);
}

export function useConfirming(): boolean {
  return usePending(useConfirmations()) !== null;
}

export function ConfirmHost() {
  const confirmations = useConfirmations();
  const asked = usePending(confirmations);
  useEffect(() => confirmations.watchKeys(), [confirmations]);
  return asked === null ? null : <ConfirmDialog confirmations={confirmations} asked={asked} />;
}
