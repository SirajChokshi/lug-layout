import {
  INHERITED_COLOR,
  ONE_SHEET,
  resolveLines,
  type CatalogBom,
  type CatalogSystem,
  type Crosswalk,
} from "./catalog-ids.ts";

export interface RepeatedModel {
  readonly parts: ReadonlyArray<string>;
  readonly copies: number;
}

export type SheetCopies = ReadonlyMap<string, number>;

export const ONE_OF_EACH_SHEET: SheetCopies = new Map();

export function sheetCopies(
  models: ReadonlyArray<RepeatedModel>,
  crosswalk: Crosswalk,
  system: CatalogSystem,
): SheetCopies {
  const byStickerPart = new Map<string, number>();
  for (const { parts, copies } of models) {
    const lines = parts.map((part) => ({ part, ldrawColor: INHERITED_COLOR, quantity: copies }));
    for (const { part } of resolveLines(lines, crosswalk, system)) {
      if (crosswalk.parts.get(part)?.stickerSheet !== true) continue;
      byStickerPart.set(part, Math.max(byStickerPart.get(part) ?? ONE_SHEET, copies));
    }
  }
  return byStickerPart;
}

export function sheetsWanted(
  copies: SheetCopies,
  crosswalk: Crosswalk,
  system: CatalogSystem,
): ReadonlyMap<string, number> {
  const bySheet = new Map<string, number>();
  for (const [part, wanted] of copies) {
    const sheet = crosswalk.parts.get(part)?.[system] ?? null;
    if (sheet !== null) bySheet.set(sheet, Math.max(bySheet.get(sheet) ?? ONE_SHEET, wanted));
  }
  return bySheet;
}

export function withSheetCopies(
  catalog: CatalogBom,
  copies: SheetCopies,
  crosswalk: Crosswalk,
): CatalogBom {
  const wanted = sheetsWanted(copies, crosswalk, catalog.system);
  const lines = catalog.lines.map((line) =>
    line.stickerSheet ? { ...line, quantity: wanted.get(line.part) ?? line.quantity } : line,
  );
  const sheets = lines.reduce((sum, line) => sum + (line.stickerSheet ? line.quantity : 0), 0);
  return { ...catalog, lines, folded: { ...catalog.folded, sheets } };
}
