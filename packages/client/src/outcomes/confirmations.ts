import { injectable } from "inversify";

export interface ConfirmRequest {
  readonly title: string;
  readonly detail: string;
  readonly action: string;
}

export interface IConfirmations {
  ask(request: ConfirmRequest): Promise<boolean>;
  pending(): ConfirmRequest | null;
  answer(confirmed: boolean): void;
  subscribe(listener: () => void): () => void;
  watchKeys(): () => void;
  hold(dialog: HTMLElement, keepFocus: () => void): () => void;
}

interface Asked {
  readonly request: ConfirmRequest;
  readonly resolve: (confirmed: boolean) => void;
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

function keyOf(event: KeyboardEvent): string {
  return event.code || event.key;
}

function refuseDrop(event: DragEvent): void {
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
}

function closePopovers(): void {
  for (const open of document.querySelectorAll<HTMLElement>(":popover-open")) open.hidePopover();
}

@injectable()
export class Confirmations implements IConfirmations {
  private asked: Asked | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly heldKeys = new Set<string>();

  ask(request: ConfirmRequest): Promise<boolean> {
    this.answer(false);
    return new Promise((resolve) => {
      this.asked = { request, resolve };
      this.changed();
    });
  }

  pending(): ConfirmRequest | null {
    return this.asked?.request ?? null;
  }

  answer(confirmed: boolean): void {
    const asked = this.asked;
    if (asked === null) return;
    this.asked = null;
    this.changed();
    asked.resolve(confirmed);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  watchKeys(): () => void {
    const onKeyDown = (event: KeyboardEvent): void => {
      this.heldKeys.add(keyOf(event));
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      this.heldKeys.delete(keyOf(event));
    };
    const onBlur = (): void => this.heldKeys.clear();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      this.heldKeys.clear();
    };
  }

  hold(dialog: HTMLElement, keepFocus: () => void): () => void {
    closePopovers();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Tab") return;
      event.stopImmediatePropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        if (!event.repeat) this.answer(false);
        return;
      }
      if (SCROLL_KEYS.has(event.key)) return;
      const target = event.target;
      const activates =
        (event.key === "Enter" || event.key === " ") &&
        target instanceof HTMLButtonElement &&
        dialog.contains(target);
      if (!activates || event.repeat) event.preventDefault();
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (event.target instanceof Node && !dialog.contains(event.target)) keepFocus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("dragover", refuseDrop, true);
    window.addEventListener("drop", refuseDrop, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("dragover", refuseDrop, true);
      window.removeEventListener("drop", refuseDrop, true);
      this.swallowHeld();
    };
  }

  private swallowHeld(): void {
    const swallowed = new Set(this.heldKeys);
    if (swallowed.size === 0) return;
    const release = (): void => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", release);
    };
    const drop = (key: string): void => {
      swallowed.delete(key);
      if (swallowed.size === 0) release();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const key = keyOf(event);
      if (!swallowed.has(key)) return;
      if (!event.repeat) {
        drop(key);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onKeyUp = (event: KeyboardEvent): void => drop(keyOf(event));
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", release);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
