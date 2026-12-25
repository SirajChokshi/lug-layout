import { importedSha256 } from "@brr/schema/world";
import { listedOnItsOwn } from "../catalog/catalog-listing.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";

export function replaceChoices(
  catalog: ReadonlyArray<CatalogItemView>,
  item: string,
): ReadonlyArray<CatalogItemView> {
  if (importedSha256(item) === null) return [];
  return catalog.filter(
    (choice) => choice.id !== item && importedSha256(choice.id) !== null && listedOnItsOwn(choice),
  );
}
