import { LAYOUT_ID } from "./skip-links.tsx";

const LEFT_BUTTON = 0;

function keepMenuShut(event: Event): void {
  event.preventDefault();
}

export function passNavigationToCanvas(layer: Element): () => void {
  const canvas = document.getElementById(LAYOUT_ID);
  const passWheel = (event: Event): void => {
    if (!(event instanceof WheelEvent)) return;
    event.preventDefault();
    canvas?.dispatchEvent(new WheelEvent(event.type, event));
  };
  const passPress = (event: Event): void => {
    if (!(event instanceof PointerEvent) || event.button === LEFT_BUTTON) return;
    canvas?.dispatchEvent(new PointerEvent(event.type, event));
  };
  layer.addEventListener("wheel", passWheel, { passive: false });
  layer.addEventListener("pointerdown", passPress);
  layer.addEventListener("contextmenu", keepMenuShut);
  return () => {
    layer.removeEventListener("wheel", passWheel);
    layer.removeEventListener("pointerdown", passPress);
    layer.removeEventListener("contextmenu", keepMenuShut);
  };
}
