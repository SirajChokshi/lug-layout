import type { BrickLinkVia, CrosswalkFile, ManifestPart } from "@brr/schema/bundle";
import type { CatalogCrosswalk } from "./part-bundle.ts";

const BRICKLINK_FROM_KEYWORD = "ldraw-keyword";
const BRICKLINK_FROM_AGREEING_VARIANTS = "variants:";
const BRICKLINK_FROM_REPLACEMENT = "obsolete:";
const LDRAW_NAMESPACE = "ldraw:";

function bricklinkFromKeywordOnly(file: CrosswalkFile, via: BrickLinkVia | null): boolean {
  if (via === null) return false;
  if (via === BRICKLINK_FROM_KEYWORD || via.startsWith(BRICKLINK_FROM_AGREEING_VARIANTS)) {
    return true;
  }
  if (!via.startsWith(BRICKLINK_FROM_REPLACEMENT)) return false;
  const replacement = via.slice(BRICKLINK_FROM_REPLACEMENT.length);
  return file.parts[LDRAW_NAMESPACE + replacement]?.via.bricklink === BRICKLINK_FROM_KEYWORD;
}

export function crosswalkMaps(
  file: CrosswalkFile,
  parts: ReadonlyArray<Pick<ManifestPart, "id" | "thirdParty">>,
): CatalogCrosswalk {
  return {
    thirdParty: new Map(
      parts.flatMap((part) => (part.thirdParty ? [[part.id, part.thirdParty.vendor]] : [])),
    ),
    parts: new Map(
      Object.entries(file.parts).map(([id, ids]) => [
        id,
        {
          rebrickable: ids.rebrickable,
          bricklink: ids.bricklink,
          ...(bricklinkFromKeywordOnly(file, ids.via.bricklink)
            ? { bricklinkFromKeywordOnly: true }
            : {}),
          ...(ids.components ? { components: ids.components } : {}),
          ...(ids.stickerSheet ? { stickerSheet: true } : {}),
          ...(ids.notSoldAlone ? { notSoldAlone: true } : {}),
          ...(ids.pieceOfPart ? { pieceOfPart: true } : {}),
          ...(ids.assembledAs ? { assembledAs: ids.assembledAs } : {}),
        },
      ]),
    ),
    colors: new Map(
      Object.entries(file.colors).map(([code, ids]) => [
        Number(code),
        { rebrickable: ids.rebrickable, bricklink: ids.bricklink },
      ]),
    ),
    ...(file.stickerSheetColor ? { stickerSheetColor: file.stickerSheetColor } : {}),
  };
}

export function lowestLdrawCodeOfRebrickableColor(
  claims: Iterable<readonly [ldrawCode: number, rebrickable: number | null]>,
  knownLdrawCodes: ReadonlySet<number>,
): ReadonlyMap<number, number> {
  const chosen = new Map<number, number>();
  for (const [code, rebrickable] of claims) {
    if (rebrickable === null || !knownLdrawCodes.has(code)) continue;
    const held = chosen.get(rebrickable);
    if (held === undefined || code < held) chosen.set(rebrickable, code);
  }
  return chosen;
}
