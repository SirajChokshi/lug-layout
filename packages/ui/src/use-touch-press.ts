import { useState, type PointerEvent } from "react";

export function useTouchPress() {
  const [pressed, setPressed] = useState(false);
  const release = (): void => setPressed(false);
  return {
    "data-touch-pressed": pressed ? "" : undefined,
    onPointerDown: (event: PointerEvent): void => setPressed(event.pointerType === "touch"),
    onPointerUp: release,
    onPointerCancel: release,
  };
}
