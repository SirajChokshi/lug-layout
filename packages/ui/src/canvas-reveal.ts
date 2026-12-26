import { createContext, useContext } from "react";

export const CanvasRevealContext = createContext<() => void>(() => {});

export function useCanvasReveal(): () => void {
  return useContext(CanvasRevealContext);
}
