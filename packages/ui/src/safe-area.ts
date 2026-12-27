import { SCALE_BAR_MAX_PX, safeInsets, type IEditorCamera, type ScreenRect } from "@brr/client";
import { useEffect } from "react";
import { subscribeAccessibilityDisplay } from "./accessibility-display.ts";

const FRAME_PANELS = [
  ".chrome",
  ".hotbar-dock",
  ".touch-selection",
  ".tool-outcome-overlay",
  ".showcase-bar",
  "footer",
];
const COLUMN_PANELS = [".library", ".side-panel"];
const OVERLAY_PANELS = [...FRAME_PANELS, ...COLUMN_PANELS].join(", ");
const CORNER_OVERLAYS = ".scale-bar, .canvas-key, .version-legend";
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
      const chrome = root.querySelector<HTMLElement>(":scope > .chrome");
      if (chrome && document.documentElement.dataset["textSize"] === "large") {
        root.style.setProperty("--chrome-top", `${chrome.offsetHeight}px`);
      } else {
        root.style.removeProperty("--chrome-top");
      }
      placeAboveHotbar(root);
      const panels = [...root.querySelectorAll(framingPanels(root))].map((element) =>
        element.getBoundingClientRect(),
      );
      const insets = safeInsets(window.innerWidth, window.innerHeight, panels);
      camera.setSafeArea(insets.left, insets.top, insets.right, insets.bottom);
    };
    const observer = new ResizeObserver(measure);
    for (const element of root.querySelectorAll(OVERLAY_PANELS)) observer.observe(element);
    const changes = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (!(node instanceof Element) || !node.matches(".touch-selection")) continue;
          if (node.isConnected) observer.observe(node);
          else observer.unobserve(node);
          measure();
        }
      }
    });
    changes.observe(root, { childList: true });
    window.addEventListener("resize", measure);
    camera.setFitAllOverlays(() =>
      [...root.querySelectorAll(CORNER_OVERLAYS)].flatMap((element): ScreenRect[] => {
        const rect = element.getBoundingClientRect();
        if (
          rect.width <= 0 ||
          rect.height <= 0 ||
          getComputedStyle(element).visibility === "hidden"
        ) {
          return [];
        }
        if (!element.matches(".scale-bar")) {
          return [{ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }];
        }
        const style = getComputedStyle(element);
        const padding =
          parseFloat(style.paddingLeft) +
          parseFloat(style.paddingRight) +
          parseFloat(style.borderLeftWidth) +
          parseFloat(style.borderRightWidth);
        return [
          {
            left: Math.min(rect.left, rect.right - SCALE_BAR_MAX_PX - padding),
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
          },
        ];
      }),
    );
    const unsubscribe = subscribeAccessibilityDisplay(measure);
    measure();
    return () => {
      camera.setFitAllOverlays(null);
      observer.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", measure);
      unsubscribe();
    };
  }, [camera, root]);
}
