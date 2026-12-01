import { readFile, writeFile } from "node:fs/promises";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";
import { LDRAW_NAMESPACE, movedTarget, type LdrawPartFacts } from "./crosswalk.ts";

const ManifestParts = v.looseObject({
  parts: v.array(v.looseObject({ id: v.string() })),
});

function renumberedMove(facts: LdrawPartFacts | undefined): string | undefined {
  const target = movedTarget(facts)?.toLowerCase();
  return target !== undefined && target === facts?.renumbersTo ? target : undefined;
}

function renumberedTarget(id: string, ldrawParts: ReadonlyMap<string, LdrawPartFacts>): string {
  const seen = new Set([id]);
  let current = id;
  for (
    let next = renumberedMove(ldrawParts.get(current));
    next !== undefined && !seen.has(next);
    next = renumberedMove(ldrawParts.get(current))
  ) {
    seen.add(next);
    current = next;
  }
  return current;
}

export function partsMovedTo(
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const movedTo = new Map<string, string[]>();
  for (const id of ldrawParts.keys()) {
    const target = renumberedTarget(id, ldrawParts);
    if (target === id) continue;
    const from = movedTo.get(target) ?? [];
    from.push(id);
    movedTo.set(target, from);
  }
  for (const from of movedTo.values()) from.sort();
  return movedTo;
}

export async function attachMovedFrom(
  manifestPath: string,
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
): Promise<void> {
  const manifest = decodedOrThrow(
    decode(ManifestParts, JSON.parse(await readFile(manifestPath, "utf8"))),
    manifestPath,
  );
  const movedTo = partsMovedTo(ldrawParts);
  const parts = manifest.parts.map((part) => {
    const from = part.id.startsWith(LDRAW_NAMESPACE)
      ? movedTo.get(part.id.slice(LDRAW_NAMESPACE.length))
      : undefined;
    return from === undefined
      ? part
      : { ...part, movedFrom: from.map((id) => `${LDRAW_NAMESPACE}${id}`) };
  });
  await writeFile(manifestPath, `${JSON.stringify({ ...manifest, parts }, null, 2)}\n`);
}
