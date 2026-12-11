import { ASSEMBLY_ROOT, NO_NODE, type ModelAssembly } from "@brr/domain";
import { WHOLE_FILE_PIECE, type PieceSpec } from "@brr/schema/world";

function instanceKey(assembly: ModelAssembly, node: number): string {
  return assembly.instances(node).toSorted().join(" ");
}

function tokenInVariant(
  source: ModelAssembly,
  variant: ModelAssembly,
  token: string,
): string | null {
  if (token === WHOLE_FILE_PIECE) return WHOLE_FILE_PIECE;
  const node = source.nodeWithToken(token);
  if (node === NO_NODE) return null;
  const wanted = instanceKey(source, node);
  const name = source.nameOf(node);
  let first = NO_NODE;
  for (let at = 0; at < variant.size; at++) {
    if (at === ASSEMBLY_ROOT || instanceKey(variant, at) !== wanted) continue;
    if (variant.nameOf(at) === name) return variant.tokenOf(at);
    if (first === NO_NODE) first = at;
  }
  return first === NO_NODE ? null : variant.tokenOf(first);
}

export function pieceInVariant(
  source: ModelAssembly,
  variant: ModelAssembly,
  spec: PieceSpec,
): PieceSpec | null {
  const keep = tokenInVariant(source, variant, spec.keep);
  if (keep === null) return null;
  const without: string[] = [];
  for (const token of spec.without) {
    const moved = tokenInVariant(source, variant, token);
    if (moved === null) return null;
    without.push(moved);
  }
  return spec.seat === undefined ? { keep, without } : { keep, without, seat: spec.seat };
}
