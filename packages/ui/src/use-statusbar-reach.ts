import { useEffect } from "react";

const STATUSBAR_REACH = "--statusbar-reach";

export function useStatusbarReach(root: HTMLElement | null): void {
  useEffect(() => {
    const footer = root?.querySelector<HTMLElement>(":scope > .editor-footer");
    if (!root || !footer) return;
    const measure = (): void => {
      root.style.setProperty(STATUSBAR_REACH, `${footer.offsetHeight}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(footer);
    measure();
    return () => {
      observer.disconnect();
      root.style.removeProperty(STATUSBAR_REACH);
    };
  }, [root]);
}
