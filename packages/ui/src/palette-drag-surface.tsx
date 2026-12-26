export function PaletteDragSurface({ draggable }: { readonly draggable: boolean | undefined }) {
  if (!draggable) return null;
  return <span className="palette-drag-surface" />;
}
