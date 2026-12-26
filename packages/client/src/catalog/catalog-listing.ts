import { isCustomPartId } from "@brr/schema/bundle";
import { partDisplayTitle } from "../bom/part-labels.ts";
import { FRAME_ORIGIN_META } from "../edit/frame-variant.ts";
import { partItemId } from "../edit/placeable.ts";
import { builderName, partTitle } from "../outcomes/builder-name.ts";
import { colorDisplayName } from "./palette-index.ts";
import type { CatalogColorView, CatalogItemView } from "./placeable-catalog.ts";

export type CatalogListing =
  | { readonly kind: "part"; readonly item: string }
  | { readonly kind: "variant"; readonly item: string }
  | { readonly kind: "assembly"; readonly item: string }
  | { readonly kind: "copy"; readonly item: string }
  | { readonly kind: "generated" };

export type ImportListing =
  | { readonly kind: "file" }
  | {
      readonly kind: "part";
      readonly item: string;
      readonly label: string;
      readonly shortLabel: string;
      readonly color: CatalogColorView;
    }
  | { readonly kind: "variant"; readonly sourceTag: string; readonly sourceName: string }
  | { readonly kind: "generated"; readonly label: string };

export interface ImportFacts {
  readonly text: string | null;
  readonly partIds: ReadonlyArray<string>;
  readonly instanceCount: number;
  readonly ldrawColor: ArrayLike<number>;
  readonly titleOf: (partId: string) => string | undefined;
  readonly colorOf: (code: number) => CatalogColorView | undefined;
}

const APP_AUTHOR = "Brick Railroad";
const FRAME_VARIANT_PREFIX = "brr-frame-";

const FRAME_VARIANT_FILE = new RegExp(
  `^[ \\t]*0[ \\t]+FILE[ \\t]+${FRAME_VARIANT_PREFIX}(?<tag>[0-9a-f]{16})-\\S+\\.ldr[ \\t]*\\r?\\n[ \\t]*0[ \\t]+(?<source>.+?), \\S+ \\S+ \\S+ LDU from its own origin[ \\t]*$`,
  "mu",
);
const FRAME_VARIANT_HEADER = new RegExp(
  `^[ \\t]*0[ \\t]+(?:FILE[ \\t]+${FRAME_VARIANT_PREFIX}\\S*|Name:[ \\t]+${FRAME_VARIANT_PREFIX}\\S*|.+, \\S+ \\S+ \\S+ LDU from its own origin)[ \\t]*$`,
  "u",
);
const TIPPED_VARIANT_PREFIX = "brr-tip-";
const TIPPED_VARIANT_FILE = new RegExp(
  `^[ \\t]*0[ \\t]+FILE[ \\t]+${TIPPED_VARIANT_PREFIX}(?<tag>[0-9a-f]{16})-\\d+\\.ldr[ \\t]*\\r?\\n[ \\t]*0[ \\t]+(?<source>.+?), tipped to orientation \\d+[ \\t]*$`,
  "mu",
);
const TIPPED_VARIANT_HEADER = new RegExp(
  `^[ \\t]*0[ \\t]+(?:FILE[ \\t]+${TIPPED_VARIANT_PREFIX}\\S*|Name:[ \\t]+${TIPPED_VARIANT_PREFIX}\\S*|.+, tipped to orientation \\d+)[ \\t]*$`,
  "u",
);
const HEADER_LINE = /^[ \t]*0[ \t]+(?!FILE\b)\S/u;
const APP_AUTHORED = new RegExp(`^[ \\t]*0[ \\t]+Author:[ \\t]+${APP_AUTHOR}[ \\t]*$`, "mu");
const TITLE_LINE = /^[ \t]*0[ \t]+(?<title>(?![!~])(?!Name:|Author:|FILE\b)\S.*?)[ \t]*$/mu;
const INHERITED_COLOURS: ReadonlySet<number> = new Set([16, 24]);

function singlePart(facts: ImportFacts): ImportListing | null {
  const [partId] = facts.partIds;
  const code = facts.ldrawColor[0];
  if (facts.instanceCount !== 1 || facts.partIds.length !== 1) return null;
  if (partId === undefined || code === undefined || isCustomPartId(partId)) return null;
  if (INHERITED_COLOURS.has(code)) return null;
  const title = facts.titleOf(partId);
  const color = facts.colorOf(code);
  if (title === undefined || color === undefined) return null;
  const shown = partDisplayTitle(partId, title, (id) => facts.titleOf(id) ?? null);
  const named = partTitle(partId, shown);
  return {
    kind: "part",
    item: partItemId(partId, code),
    label: `${named}, ${colorDisplayName(color.name)}`,
    shortLabel: builderName(shown),
    color,
  };
}

function isFrameVariantLine(line: string): boolean {
  return (
    FRAME_VARIANT_HEADER.test(line) ||
    TIPPED_VARIANT_HEADER.test(line) ||
    line.trim() === FRAME_ORIGIN_META
  );
}

function hasOwnHeader(text: string): boolean {
  return text.split(/\r?\n/u).some((line) => HEADER_LINE.test(line) && !isFrameVariantLine(line));
}

export function variantSourceTag(text: string): string | null {
  return (FRAME_VARIANT_FILE.exec(text) ?? TIPPED_VARIANT_FILE.exec(text))?.groups?.["tag"] ?? null;
}

export function importListing(facts: ImportFacts): ImportListing {
  const text = facts.text ?? "";
  const variant = (FRAME_VARIANT_FILE.exec(text) ?? TIPPED_VARIANT_FILE.exec(text))?.groups;
  const part = hasOwnHeader(text) ? null : singlePart(facts);
  if (part !== null) return part;
  if (variant?.["tag"] !== undefined && variant["source"] !== undefined) {
    return { kind: "variant", sourceTag: variant["tag"], sourceName: variant["source"] };
  }
  if (APP_AUTHORED.test(text)) {
    const title = TITLE_LINE.exec(text)?.groups?.["title"];
    if (title !== undefined) return { kind: "generated", label: title };
  }
  return { kind: "file" };
}

export function catalogItemOf(view: Pick<CatalogItemView, "id" | "listing">): string {
  const { listing } = view;
  return listing === undefined || listing.kind === "generated" ? view.id : listing.item;
}

export function listedOnItsOwn(view: Pick<CatalogItemView, "listing">): boolean {
  return view.listing === undefined;
}

export type CatalogKind = CatalogItemView["kind"] | "part";

export function catalogKind(view: Pick<CatalogItemView, "kind" | "listing">): CatalogKind {
  return view.listing?.kind === "part" ? "part" : view.kind;
}

export function listedInFind(view: Pick<CatalogItemView, "listing">): boolean {
  return listedOnItsOwn(view) || view.listing?.kind === "part";
}

export function catalogView(
  catalog: ReadonlyArray<CatalogItemView>,
  item: string,
  preferred: string | null = null,
): CatalogItemView | undefined {
  let found: CatalogItemView | undefined;
  for (const view of catalog) {
    if (view.id === preferred && catalogItemOf(view) === item) return view;
    if (view.id === item) found = view;
    else if (found === undefined && catalogItemOf(view) === item) found = view;
  }
  return found;
}
