import { safeInsets, type IEditorCamera } from "@brr/client";
import { useEffect } from "react";

const OVERLAY_PANELS = [
  ".chrome",
  ".library",
  ".side-panel",
  ".tool-hud",
  ".tool-outcome-overlay",
  "footer",
].join(", ");
const TOOL_HUD = ".tool-hud";
const TOOL_HUD_BLOCK = "--tool-hud-block";

function placeAboveToolHud(root: HTMLElement): void {
  const hud = root.querySelector(TOOL_HUD)?.getBoundingClientRect();
  if (hud) root.style.setProperty(TOOL_HUD_BLOCK, `${hud.height}px`);
}

export function useSafeArea(camera: IEditorCamera, root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    const measure = (): void => {
      placeAboveToolHud(root);
      const panels = [...root.querySelectorAll(OVERLAY_PANELS)].map((panel) =>
        panel.getBoundingClientRect(),
      );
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
