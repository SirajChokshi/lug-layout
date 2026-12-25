import { importedSha256 } from "@brr/schema/world";
import { catalogView } from "../catalog/catalog-listing.ts";
import { withoutYear } from "../catalog/model-label.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import { sizeText, type ItemSize } from "../edit/size-labels.ts";
import { canPin, hotbarInCatalog, type Hotbar } from "./hotbar.ts";

export interface HotbarFootprint {
  readonly studsWide: number;
  readonly studsDeep: number;
  readonly sizeLabel: string;
  readonly wideShare: number;
  readonly deepShare: number;
}

export interface HotbarSlotView {
  readonly item: string;
  readonly pick: string;
  readonly label: string;
  readonly caption: string;
  readonly captionNumber: number | null;
  readonly footprint: HotbarFootprint | null;
  readonly color: string | null;
  readonly sketch: string | null;
  readonly pictured: boolean;
  readonly pinned: boolean;
  readonly pinnable: boolean;
}

interface SlotItem {
  readonly label: string;
  readonly caption: string;
  readonly captionNumber: number | null;
  readonly studsWide: number;
  readonly studsDeep: number;
  readonly size: ItemSize;
  readonly color: string | null;
  readonly sketch: string | null;
  readonly pictured: boolean;
}

export interface ItemCaption {
  readonly text: string;
  readonly number: number | null;
}

export function itemCaption(item: Pick<CatalogItemView, "shortLabel" | "numbered">): ItemCaption {
  const { numbered } = item;
  return numbered
    ? { text: withoutYear(numbered.name), number: numbered.number }
    : { text: item.shortLabel, number: null };
}

function catalogSlot(item: CatalogItemView): SlotItem {
  const caption = itemCaption(item);
  return {
    label: item.label,
    caption: caption.text,
    captionNumber: caption.number,
    studsWide: item.studsWide,
    studsDeep: item.studsDeep,
    size: item.size,
    color: item.color?.rgb ?? null,
    sketch: item.planSketch ?? null,
    pictured: !item.color && !item.planSketch && importedSha256(item.id) !== null,
  };
}

function longestSide(item: SlotItem | undefined): number {
  return item && item.studsWide > 0 && item.studsDeep > 0
    ? Math.max(item.studsWide, item.studsDeep)
    : 0;
}

function slotItem(
  { item: id, pick }: Hotbar["slots"][number],
  catalog: ReadonlyArray<CatalogItemView>,
): SlotItem | undefined {
  const item = catalogView(catalog, id, pick);
  return item ? catalogSlot(item) : undefined;
}

export function hotbarView(
  kept: Hotbar,
  catalog: ReadonlyArray<CatalogItemView>,
): ReadonlyArray<HotbarSlotView> {
  const hotbar = hotbarInCatalog(kept, catalog);
  const items = hotbar.slots.map((slot) => slotItem(slot, catalog));
  const longest = Math.max(
    0,
    ...items.map((item) => (item?.sketch || item?.pictured ? 0 : longestSide(item))),
  );
  const pinsLeft = canPin(hotbar);
  return hotbar.slots.map(({ item: id, pick, pinned }, slot) => {
    const item = items[slot];
    return {
      item: id,
      pick,
      label: (item?.label ?? id).replaceAll("_", " "),
      caption: item?.caption ?? id,
      captionNumber: item?.captionNumber ?? null,
      footprint:
        item && longestSide(item) > 0
          ? {
              studsWide: item.studsWide,
              studsDeep: item.studsDeep,
              sizeLabel: sizeText(item.size, "compact"),
              wideShare: item.studsWide / longest,
              deepShare: item.studsDeep / longest,
            }
          : null,
      color: item?.color ?? null,
      sketch: item?.sketch ?? null,
      pictured: item?.pictured ?? false,
      pinned,
      pinnable: pinned || pinsLeft,
    };
  });
}
