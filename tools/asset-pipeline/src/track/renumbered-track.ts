import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { LDRAW_NAMESPACE, type LdrawPartFacts } from "../catalog/crosswalk.ts";
import { MANIFEST_FILE } from "../publish.ts";

const MOVED_PREFIX = "~Moved to ";
const ALIAS_PREFIX = "=";
const INHERITED_COLOR = 16;
const IDENTITY_TRANSFORM: ReadonlyArray<number> = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];

const RenumberingInputs = v.object({
  trackCatalog: v.looseObject({ pieces: v.array(v.looseObject({ part: v.string() })) }),
});

export interface RenumberedTrackPart {
  readonly part: string;
  readonly piece: string;
}

function renumbers(facts: LdrawPartFacts | undefined): string | undefined {
  const reference = facts?.soleReference;
  if (!facts || !reference) return undefined;
  const renamed = facts.title.startsWith(MOVED_PREFIX) || facts.title.startsWith(ALIAS_PREFIX);
  const unchanged =
    reference.color === INHERITED_COLOR &&
    IDENTITY_TRANSFORM.every((value, k) => reference.transform[k] === value);
  return renamed && unchanged ? reference.id : undefined;
}

function renumberedPart(id: string, ldrawParts: ReadonlyMap<string, LdrawPartFacts>): string {
  const seen = new Set([id]);
  let current = id;
  for (
    let target = renumbers(ldrawParts.get(current));
    target !== undefined && !seen.has(target);
    target = renumbers(ldrawParts.get(current))
  ) {
    seen.add(target);
    current = target;
  }
  return current;
}

export async function attachRenumberedTrackParts(
  directory: string,
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
): Promise<ReadonlyArray<RenumberedTrackPart>> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const manifest: Record<string, unknown> = JSON.parse(await readFile(manifestPath, "utf8"));
  const { trackCatalog } = decodedOrThrow(decode(RenumberingInputs, manifest), manifestPath);
  const pieceParts = new Set(trackCatalog.pieces.map((piece) => piece.part));
  const renumbered = [...ldrawParts.keys()].toSorted().flatMap((id) => {
    const part = `${LDRAW_NAMESPACE}${id}`;
    const piece = `${LDRAW_NAMESPACE}${renumberedPart(id, ldrawParts)}`;
    return piece !== part && pieceParts.has(piece) ? [{ part, piece }] : [];
  });
  const pieces = trackCatalog.pieces.map((piece) => {
    const renumberedFrom = renumbered
      .filter((entry) => entry.piece === piece.part)
      .map((entry) => entry.part);
    return renumberedFrom.length > 0 ? { ...piece, renumberedFrom } : piece;
  });
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, trackCatalog: { ...trackCatalog, pieces } }, null, 2)}\n`,
  );
  return renumbered;
}
