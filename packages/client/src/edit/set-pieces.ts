import { ASSEMBLY_ROOT, NO_NODE, type ModelAssembly } from "@brr/domain";
import {
  importRef,
  pieceOfRef,
  WHOLE_FILE_PIECE,
  setCopyRef,
  type PieceOfFile,
  type PieceSpec,
} from "@brr/schema/world";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { Placeable } from "./placeable.ts";

export function rejoinedPiece(set: PieceOfFile, piece: PieceOfFile): PieceSpec | null {
  if (
    set.sha256 !== piece.sha256 ||
    set.copyOf !== piece.copyOf ||
    set.seat !== "set" ||
    piece.seat !== "set" ||
    piece.keep === WHOLE_FILE_PIECE ||
    !set.without.includes(piece.keep)
  ) {
    return null;
  }
  return {
    keep: set.keep,
    without: [
      ...new Set([...set.without.filter((token) => token !== piece.keep), ...piece.without]),
    ],
  };
}

export function wholeRefOf(piece: PieceOfFile): string {
  return piece.copyOf === null ? importRef(piece.sha256) : setCopyRef(piece.sha256, piece.copyOf);
}

export function loadedPlaceable(
  catalog: IPlaceableCatalog,
  ref: string,
  color: number,
): Placeable | null {
  const target = catalog.resolveRef(ref, color);
  return target === null ? null : (catalog.placeables()[target.refId] ?? null);
}

export function paletteSetRef(catalog: IPlaceableCatalog, piece: PieceOfFile): string | null {
  if (piece.copyOf === null) return null;
  for (const origin of ["omr", "generated"]) {
    const id = `${origin}:${piece.copyOf}`;
    if (catalog.itemView(id)?.fileSha256 === piece.sha256) return id;
  }
  return null;
}

export function pieceInstanceSet(
  assembly: ModelAssembly,
  spec: PieceSpec,
): ReadonlySet<number> | null {
  const keep = spec.keep === WHOLE_FILE_PIECE ? ASSEMBLY_ROOT : assembly.nodeWithToken(spec.keep);
  if (keep === NO_NODE) return null;
  const kept = new Set(assembly.instances(keep));
  for (const token of spec.without) {
    const node = assembly.nodeWithToken(token);
    if (node === NO_NODE) return null;
    for (const instance of assembly.instances(node)) kept.delete(instance);
  }
  return kept;
}

interface CountedPiece {
  readonly refId: number;
  readonly instances: ReadonlySet<number>;
  count: number;
}

type CountedSet = Pick<Placeable, "id" | "label" | "parts">;

export interface CompleteSets {
  readonly remaining: ReadonlyMap<number, number>;
  readonly complete: ReadonlyArray<{ readonly placeable: CountedSet; readonly count: number }>;
  readonly transfers: ReadonlyArray<{
    readonly from: string;
    readonly to: string;
    readonly count: number;
  }>;
}

export function completeSets(
  catalog: IPlaceableCatalog,
  placed: ReadonlyMap<number, number>,
): CompleteSets {
  const groups = new Map<
    string,
    { whole: Placeable; original: CountedSet; pieces: CountedPiece[] }
  >();
  for (const [refId, count] of placed) {
    const placeable = catalog.placeables()[refId];
    const piece = placeable ? pieceOfRef(placeable.id) : null;
    if (!placeable || piece === null || count <= 0) continue;
    const key = `${wholeRefOf(piece)} ${placeable.worldColor}`;
    let group = groups.get(key);
    if (!group) {
      const whole = loadedPlaceable(catalog, wholeRefOf(piece), placeable.worldColor);
      if (whole === null) continue;
      const palette = paletteSetRef(catalog, piece);
      const paletteView = palette === null ? undefined : catalog.itemView(palette);
      const original: CountedSet =
        (palette === null ? null : loadedPlaceable(catalog, palette, placeable.worldColor)) ??
        (paletteView === undefined
          ? whole
          : { id: paletteView.id, label: paletteView.label, parts: whole.parts });
      group = { whole, original, pieces: [] };
      groups.set(key, group);
    }
    const instances = pieceInstanceSet(catalog.assembly(group.whole), piece);
    if (instances !== null) group.pieces.push({ refId, instances, count });
  }

  const remaining = new Map(placed);
  const complete: { placeable: CountedSet; count: number }[] = [];
  const transfers: { from: string; to: string; count: number }[] = [];
  for (const { whole, original, pieces } of groups.values()) {
    const total = catalog.assembly(whole).instances(ASSEMBLY_ROOT).length;
    if (total === 0) continue;
    pieces.sort((a, b) => b.instances.size - a.instances.size);
    let sets = 0;
    for (;;) {
      let found: CountedPiece[] | null = null;
      for (const start of pieces) {
        if (start.count === 0) continue;
        const covered = new Set(start.instances);
        const used = [start];
        for (const piece of pieces) {
          if (covered.size === total) break;
          if (piece === start || piece.count === 0) continue;
          let overlaps = false;
          for (const instance of piece.instances) {
            if (covered.has(instance)) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) continue;
          for (const instance of piece.instances) covered.add(instance);
          used.push(piece);
        }
        if (covered.size === total) {
          found = used;
          break;
        }
      }
      if (found === null) break;
      const times = Math.min(...found.map((piece) => piece.count));
      for (const piece of found) {
        piece.count -= times;
        const from = catalog.placeables()[piece.refId];
        if (from) transfers.push({ from: from.id, to: original.id, count: times });
        const left = (remaining.get(piece.refId) ?? 0) - times;
        if (left > 0) remaining.set(piece.refId, left);
        else remaining.delete(piece.refId);
      }
      sets += times;
    }
    if (sets > 0) complete.push({ placeable: original, count: sets });
  }
  return { remaining, complete, transfers };
}
