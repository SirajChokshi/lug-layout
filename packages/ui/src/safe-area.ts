import { safeInsets, type IEditorCamera } from "@brr/client";
import { useEffect } from "react";

const FRAME_PANELS = [".chrome", ".tool-hud", ".tool-outcome-overlay", ".showcase-bar", "footer"];
const COLUMN_PANELS = [".library", ".side-panel"];
const OVERLAY_PANELS = [...FRAME_PANELS, ...COLUMN_PANELS].join(", ");
const TOOL_HUD = ".tool-hud";
const TOOL_HUD_BLOCK = "--tool-hud-block";

function framingPanels(root: HTMLElement): string {
  return root.dataset["layout"] === "narrow" ? FRAME_PANELS.join(", ") : OVERLAY_PANELS;
}

function placeAboveToolHud(root: HTMLElement): void {
  const hud = root.querySelector(TOOL_HUD)?.getBoundingClientRect();
  if (hud) root.style.setProperty(TOOL_HUD_BLOCK, `${hud.height}px`);
}

export function useSafeArea(camera: IEditorCamera, root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    const measure = (): void => {
      placeAboveToolHud(root);
      const panels = [...root.querySelectorAll(framingPanels(root))].map((element) =>
        element.getBoundingClientRect(),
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
