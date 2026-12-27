interface OverlaySize {
  width: number;
  height: number;
}

const sizes = new Map<Element, OverlaySize>();
let observer: ResizeObserver | null = null;

export function observeOverlaySize(layer: SVGSVGElement): () => void {
  sizes.set(layer, { width: layer.clientWidth, height: layer.clientHeight });
  observer ??= new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      const size = sizes.get(target);
      if (size !== undefined) {
        size.width = Math.round(contentRect.width);
        size.height = Math.round(contentRect.height);
      }
    }
  });
  observer.observe(layer);
  return () => {
    observer?.unobserve(layer);
    sizes.delete(layer);
  };
}

export function overlaySize(layer: SVGSVGElement): Readonly<OverlaySize> {
  return sizes.get(layer) ?? { width: layer.clientWidth, height: layer.clientHeight };
}
