import { importedSha256 } from "@brr/schema/world";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";

function replaceable(
  catalog: ReadonlyArray<CatalogItemView>,
  item: string,
): (choice: CatalogItemView) => boolean {
  if (catalog.some((entry) => entry.id === item && entry.kind === "track")) {
    return (choice) => choice.kind === "track";
  }
  if (importedSha256(item) !== null) return (choice) => importedSha256(choice.id) !== null;
  return () => false;
}

export function replaceChoices(
  catalog: ReadonlyArray<CatalogItemView>,
  item: string,
): ReadonlyArray<CatalogItemView> {
  const fits = replaceable(catalog, item);
  return catalog.filter((choice) => choice.id !== item && fits(choice));
}
