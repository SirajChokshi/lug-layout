import type { LibraryPartIndex } from "./library-part-index.ts";
import type { ILibraryPartSearch } from "./library-part-search.ts";
import type { OmrSetIndex } from "./omr-set-index.ts";
import type { IOmrSetSearch } from "./omr-set-search.ts";
import type { PaletteIndex } from "./palette-index.ts";
import type { AssemblyIndex } from "./set-assemblies.ts";
import type { WordSource } from "./word-coverage.ts";

export interface CatalogIndexes {
  readonly index: PaletteIndex;
  readonly assemblies: AssemblyIndex;
  readonly parts: LibraryPartIndex | null;
  readonly sets: OmrSetIndex | null;
}

type PartSource = Pick<ILibraryPartSearch, "loaded" | "view">;
type SetSource = Pick<IOmrSetSearch, "loaded" | "view">;

export function stillLoading(source: PartSource | SetSource): boolean {
  const { status } = source.view();
  return source.loaded() === null && status !== "off" && status !== "unavailable";
}

export function catalogIndexes(
  { index, assemblies }: Pick<CatalogIndexes, "index" | "assemblies">,
  library: PartSource,
  omrSets: SetSource,
): CatalogIndexes {
  return { index, assemblies, parts: library.loaded(), sets: omrSets.loaded() };
}

export function wordSources({
  index,
  assemblies,
  parts,
  sets,
}: CatalogIndexes): ReadonlyArray<WordSource> {
  return [index, assemblies, parts, sets].filter((source) => source !== null);
}
