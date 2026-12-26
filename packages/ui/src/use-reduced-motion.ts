import type { IEditorCamera } from "@brr/client";
import { useEffect } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function useReducedMotion(camera: Pick<IEditorCamera, "setReducedMotion">): void {
  useEffect(() => {
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const apply = (): void => camera.setReducedMotion(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [camera]);
}
