import { createHash } from "node:crypto";
import { PLAIN_NUMBER } from "../edit/numbered-name.ts";
import type { Placeable } from "../edit/placeable.ts";
import type { IPlaceableCatalog } from "./placeable-catalog.ts";

export async function loadCatalogItem(
  catalog: Pick<IPlaceableCatalog, "itemRefId" | "load">,
  itemId: string,
): Promise<Placeable> {
  const refId = catalog.itemRefId(itemId);
  if (refId === null) throw new Error(`${itemId} isn't in the catalog`);
  return catalog.load(refId);
}

export function importedFile(name: string, lines: ReadonlyArray<string>) {
  const text = [`0 ${name}`, `0 Name: ${name}`, "0 Author: Brick Railroad tests", ...lines, ""];
  const bytes = new TextEncoder().encode(text.join("\n"));
  return {
    name,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    number: PLAIN_NUMBER,
  };
}
