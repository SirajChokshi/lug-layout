import { readFile, writeFile } from "node:fs/promises";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";
import { LDRAW_NAMESPACE, canonicalTarget, movedTarget, type LdrawPartFacts } from "./crosswalk.ts";

const ManifestParts = v.looseObject({
  parts: v.array(v.looseObject({ id: v.string() })),
});

export function partsMovedTo(
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const movedTo = new Map<string, string[]>();
  for (const [id, facts] of ldrawParts) {
    if (movedTarget(facts) === undefined) continue;
    const target = canonicalTarget(id, ldrawParts);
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
