import { useEffect } from "react";

const TOASTS = ":scope > .toasts";
const TOAST_REACH = "--toast-reach";
const TOAST_CHANGES: MutationObserverInit = { childList: true, subtree: true, characterData: true };

function publishToastReach(root: HTMLElement): void {
  const reach = root.querySelector(TOASTS)?.getBoundingClientRect().bottom ?? 0;
  root.style.setProperty(TOAST_REACH, `${reach}px`);
}

export function useToastReach(root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    const publish = (): void => publishToastReach(root);
    const resized = new ResizeObserver(publish);
    const changed = new MutationObserver(publish);
    const watchToasts = (): void => {
      resized.disconnect();
      changed.disconnect();
      const toasts = root.querySelector(TOASTS);
      if (toasts) {
        resized.observe(toasts);
        changed.observe(toasts, TOAST_CHANGES);
      }
      publish();
    };
    const added = new MutationObserver(watchToasts);
    added.observe(root, { childList: true });
    watchToasts();
    return () => {
      added.disconnect();
      changed.disconnect();
      resized.disconnect();
    };
  }, [root]);
}
