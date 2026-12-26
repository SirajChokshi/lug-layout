import { importedSha256 } from "@brr/schema/world";
import { listedOnItsOwn } from "../catalog/catalog-listing.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import { TRACK_PIECE_PREFIX } from "./track-edit-session.ts";

function replaceable(item: string): (choice: CatalogItemView) => boolean {
  if (item.startsWith(TRACK_PIECE_PREFIX)) {
    return (choice) => choice.id.startsWith(TRACK_PIECE_PREFIX);
  }
  if (importedSha256(item) !== null) return (choice) => importedSha256(choice.id) !== null;
  return () => false;
}

export function replaceChoices(
  catalog: ReadonlyArray<CatalogItemView>,
  item: string,
): ReadonlyArray<CatalogItemView> {
  const fits = replaceable(item);
  return catalog.filter(
    (choice) =>
      choice.id !== item &&
      fits(choice) &&
      (item.startsWith(TRACK_PIECE_PREFIX) || listedOnItsOwn(choice)),
  );
}
