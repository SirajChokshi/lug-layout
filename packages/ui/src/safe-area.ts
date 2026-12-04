import { safeInsets, type IEditorCamera, type ScreenRect } from "@brr/client";
import { useEffect } from "react";

const OVERLAY_PANELS = [".chrome", ".library", ".side-panel", ".tool-hud", "footer"].join(", ");
const RESERVED_ABOVE = ".tool-outcome-reserve";

function panelRect(panel: Element): ScreenRect {
  const own = panel.getBoundingClientRect();
  const reserve = panel.querySelector(RESERVED_ABOVE)?.getBoundingClientRect();
  if (!reserve || reserve.height <= 0) return own;
  return {
    left: own.left,
    top: Math.min(own.top, reserve.top),
    right: own.right,
    bottom: own.bottom,
  };
}

export function useSafeArea(camera: IEditorCamera, root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    const measure = (): void => {
      const panels = [...root.querySelectorAll(OVERLAY_PANELS)].map(panelRect);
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
