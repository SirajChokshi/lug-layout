import { catalogView } from "../catalog/catalog-listing.ts";
import { withoutYear } from "../catalog/model-label.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import { sizeText } from "../edit/size-labels.ts";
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
  readonly pinned: boolean;
  readonly pinnable: boolean;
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

function longestSide(item: CatalogItemView): number {
  return item.studsWide > 0 && item.studsDeep > 0 ? Math.max(item.studsWide, item.studsDeep) : 0;
}

export function hotbarView(
  kept: Hotbar,
  catalog: ReadonlyArray<CatalogItemView>,
): ReadonlyArray<HotbarSlotView> {
  const hotbar = hotbarInCatalog(kept, catalog);
  const slots = hotbar.slots.flatMap((slot) => {
    const view = catalogView(catalog, slot.item, slot.pick);
    return view ? [{ ...slot, view }] : [];
  });
  const longest = Math.max(
    0,
    ...slots.map(({ view }) => (view.planSketch ? 0 : longestSide(view))),
  );
  const pinsLeft = canPin(hotbar);
  return slots.map(({ item, pick, pinned, view }) => {
    const caption = itemCaption(view);
    return {
      item,
      pick,
      label: view.label.replaceAll("_", " "),
      caption: caption.text,
      captionNumber: caption.number,
      footprint:
        longestSide(view) > 0
          ? {
              studsWide: view.studsWide,
              studsDeep: view.studsDeep,
              sizeLabel: sizeText(view.size, "compact"),
              wideShare: view.studsWide / longest,
              deepShare: view.studsDeep / longest,
            }
          : null,
      color: view.color?.rgb ?? null,
      sketch: view.planSketch ?? null,
      pinned,
      pinnable: pinned || pinsLeft,
    };
  });
}
