import { safeInsets, type IEditorCamera, type ScreenRect } from "@brr/client";
import { useEffect } from "react";

const OVERLAY_PANELS = [".chrome", ".library", ".side-panel", ".tool-hud", "footer"].join(", ");
const PASSING_LINES = ".tool-outcome";

function standingRect(panel: Element): ScreenRect {
  const rect = panel.getBoundingClientRect();
  const passing = panel.querySelector(PASSING_LINES)?.getBoundingClientRect();
  if (!passing || passing.height === 0) return rect;
  const gap = Number.parseFloat(getComputedStyle(panel).rowGap) || 0;
  return {
    left: rect.left,
    top: rect.top + passing.height + gap,
    right: rect.right,
    bottom: rect.bottom,
  };
}

export function useSafeArea(camera: IEditorCamera, root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    const measure = (): void => {
      const panels = [...root.querySelectorAll(OVERLAY_PANELS)].map(standingRect);
      const insets = safeInsets(window.innerWidth, window.innerHeight, panels);
      camera.setSafeArea(insets.left, insets.top, insets.right, insets.bottom);
    };
    const observer = new ResizeObserver(measure);
    for (const element of root.querySelectorAll(OVERLAY_PANELS)) observer.observe(element);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [camera, root]);
}
