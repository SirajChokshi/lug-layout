import { useEffect } from "react";

const TOASTS = ":scope > .toasts";
const TOAST_REACH = "--toast-reach";

function publishToastReach(root: HTMLElement): void {
  const reach = root.querySelector(TOASTS)?.getBoundingClientRect().bottom ?? 0;
  root.style.setProperty(TOAST_REACH, `${reach}px`);
}

export function useToastReach(root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    const publish = (): void => publishToastReach(root);
    const resized = new ResizeObserver(publish);
    const watchToasts = (): void => {
      resized.disconnect();
      const toasts = root.querySelector(TOASTS);
      if (toasts) resized.observe(toasts);
      publish();
    };
    const added = new MutationObserver(watchToasts);
    added.observe(root, { childList: true });
    watchToasts();
    return () => {
      added.disconnect();
      resized.disconnect();
    };
  }, [root]);
}
