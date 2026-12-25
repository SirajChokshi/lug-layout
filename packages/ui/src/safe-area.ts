import { safeInsets, type IEditorCamera } from "@brr/client";
import { useEffect } from "react";

const FRAME_PANELS = [
  ".chrome",
  ".hotbar-dock",
  ".tool-outcome-overlay",
  ".showcase-bar",
  "footer",
];
const COLUMN_PANELS = [".library", ".side-panel"];
const OVERLAY_PANELS = [...FRAME_PANELS, ...COLUMN_PANELS].join(", ");
const HOTBAR_DOCK = ".hotbar-dock";
const HOTBAR_BLOCK = "--hotbar-block";

export function coveredByPanel(clientX: number, clientY: number): boolean {
  const top = document.elementFromPoint(clientX, clientY);
  return top !== null && top.closest(OVERLAY_PANELS) !== null;
}

function framingPanels(root: HTMLElement): string {
  return root.dataset["layout"] === "narrow" ? FRAME_PANELS.join(", ") : OVERLAY_PANELS;
}

function placeAboveHotbar(root: HTMLElement): void {
  const dock = root.querySelector(HOTBAR_DOCK)?.getBoundingClientRect();
  root.style.setProperty(HOTBAR_BLOCK, `${dock?.height ?? 0}px`);
}

export function useSafeArea(camera: IEditorCamera, root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    const measure = (): void => {
      placeAboveHotbar(root);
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
