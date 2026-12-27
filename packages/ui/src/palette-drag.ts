import type { CatalogItemView, IPaletteDrag } from "@brr/client";
import type { DragEvent } from "react";

const PALETTE_ITEM_MIME = "application/x-brr-palette-item";

export interface PaletteDragProps {
  readonly draggable: true;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
}

function dragProps(drag: IPaletteDrag, key: string, start: () => void): PaletteDragProps {
  return {
    draggable: true,
    onDragStart: (event) => {
      event.dataTransfer.setData(PALETTE_ITEM_MIME, key);
      event.dataTransfer.effectAllowed = "copy";
      start();
    },
    onDragEnd: () => drag.end(),
  };
}

export function paletteDragProps(
  drag: IPaletteDrag,
  item: CatalogItemView,
): PaletteDragProps | Record<string, never> {
  if (!item.draggable) return {};
  return dragProps(drag, item.id, () => drag.start(item.id));
}

export function pickDragProps(
  drag: IPaletteDrag,
  key: string,
  pick: () => Promise<string | null>,
): PaletteDragProps {
  return dragProps(drag, key, () => drag.startPick(pick));
}

export function carriesPaletteItem(event: globalThis.DragEvent): boolean {
  return event.dataTransfer?.types.includes(PALETTE_ITEM_MIME) ?? false;
}
