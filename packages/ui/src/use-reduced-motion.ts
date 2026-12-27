import type { IEditorCamera } from "@brr/client";
import { useEffect } from "react";
import {
  accessibilityDisplay,
  startAccessibilityDisplay,
  subscribeAccessibilityDisplay,
} from "./accessibility-display.ts";

export function useReducedMotion(camera: Pick<IEditorCamera, "setReducedMotion">): void {
  useEffect(() => {
    startAccessibilityDisplay();
    let reduced = accessibilityDisplay().reducedMotion;
    camera.setReducedMotion(reduced);
    return subscribeAccessibilityDisplay(() => {
      const next = accessibilityDisplay().reducedMotion;
      if (next === reduced) return;
      reduced = next;
      camera.setReducedMotion(next);
    });
  }, [camera]);
}
