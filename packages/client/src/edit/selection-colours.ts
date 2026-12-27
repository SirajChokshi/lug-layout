import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import type { LibraryPartsFile } from "@brr/schema/bundle";
import { importedSha256, pieceOfRef } from "@brr/schema/world";
import { libraryPartFile } from "../catalog/library-part-placer.ts";
import type {
  CatalogColorView,
  CatalogItemView,
  IPlaceableCatalog,
} from "../catalog/placeable-catalog.ts";
import type { Placeable } from "./placeable.ts";
import type { ModelFileInput } from "./world-session.ts";

export interface ColourablePart {
  readonly kind: "catalog" | "library";
  readonly partId: string;
  readonly color: number;
}

export interface SelectionColours {
  readonly current: number | null;
  readonly colors: ReadonlyArray<CatalogColorView>;
  readonly locked: boolean;
  readonly unchanged: number;
}

export interface LibraryColourPart {
  readonly title: string;
  readonly colors: ReadonlyArray<CatalogColorView>;
}

const LDRAW = "ldraw:";

export function colourablePart(
  catalog: Pick<IPlaceableCatalog, "itemView">,
  placeable: Placeable,
): ColourablePart | null {
  if (placeable.kind === "baseplate" || placeable.kind === "road-plate") {
    return { kind: "catalog", partId: placeable.group, color: placeable.worldColor };
  }
  if (
    placeable.kind !== "model" ||
    importedSha256(placeable.id) === null ||
    pieceOfRef(placeable.id) !== null
  ) {
    return null;
  }
  const view = catalog.itemView(placeable.id);
  const listing = view?.listing;
  if (listing?.kind !== "part" && listing?.kind !== "variant") return null;
  if (!listing.item.startsWith(LDRAW) || !view?.color) return null;
  const at = listing.item.lastIndexOf("@");
  return at < 0
    ? null
    : { kind: "library", partId: listing.item.slice(0, at), color: view.color.code };
}

export function libraryColourParts(
  file: LibraryPartsFile,
  colors: ReadonlyArray<CatalogColorView>,
): ReadonlyMap<string, LibraryColourPart> {
  const byCode = new Map(
    colors.map((color) => [color.code, { code: color.code, name: color.name, rgb: color.rgb }]),
  );
  const parts = new Map<string, LibraryColourPart>();
  let at = 0;
  for (let i = 0; i < file.parts.id.length; i++) {
    const count = file.parts.colorCount[i] ?? 0;
    const produced = file.parts.colors.slice(at, at + count).flatMap((code) => {
      const color = byCode.get(code);
      return color === undefined ? [] : [color];
    });
    at += count;
    const id = file.parts.id[i];
    if (id !== undefined) {
      parts.set(`${LDRAW}${id}`, { title: (file.parts.title[i] ?? "").trim(), colors: produced });
    }
  }
  return parts;
}

export function catalogPartColours(
  catalog: ReadonlyArray<CatalogItemView>,
  partId: string,
): ReadonlyArray<CatalogColorView> {
  return catalog.flatMap((view) =>
    view.color && view.group === partId && (view.kind === "baseplate" || view.kind === "road-plate")
      ? [view.color]
      : [],
  );
}

export function recolouredPartFile(
  source: ModelFileInput,
  part: ColourablePart,
  title: string,
  color: CatalogColorView,
): ModelFileInput | null {
  const named = libraryPartFile({ id: part.partId.slice(LDRAW.length), title }, color);
  const lines = ldrawFileText(source.bytes).split(/(?<=\n)/u);
  const placements: Array<{ readonly index: number; readonly tokens: string[] }> = [];
  for (let i = 0; i < lines.length; i++) {
    const tokens = (lines[i] ?? "").trim().split(/\s+/u);
    if (tokens[0] === "1") placements.push({ index: i, tokens });
    else if (tokens[0] !== undefined && /^[2-5]$/u.test(tokens[0])) return null;
  }
  const actual = placements.filter(({ tokens }) => /\.dat$/iu.test(tokens.slice(14).join(" ")));
  if (actual.length !== 1) return null;
  let target = actual[0];
  if (target?.tokens[1] === "16") {
    const wrappers = placements.filter(
      ({ tokens }) => !/\.dat$/iu.test(tokens.slice(14).join(" ")) && tokens[1] !== "16",
    );
    if (wrappers.length !== 1) return null;
    target = wrappers[0];
  }
  if (target === undefined) return null;
  const line = lines[target.index] ?? "";
  lines[target.index] = line.replace(/^(\s*1\s+)\S+/u, `$1${color.code}`);
  return { name: named.name, bytes: new TextEncoder().encode(lines.join("")) };
}
