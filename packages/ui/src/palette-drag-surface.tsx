import type { CatalogItemView } from "@brr/client";

export function PaletteDragSurface({ item }: { readonly item: CatalogItemView | undefined }) {
  if (!item?.draggable) return null;
  return <span className="palette-drag-surface" />;
}
