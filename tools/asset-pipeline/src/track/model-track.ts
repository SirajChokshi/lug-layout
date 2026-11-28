import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { canonicalTarget, LDRAW_NAMESPACE, type LdrawPartFacts } from "../catalog/crosswalk.ts";
import { MANIFEST_FILE } from "../publish.ts";

const TrackInputs = v.object({
  models: v.array(v.looseObject({ file: v.string() })),
  trackCatalog: v.object({ pieces: v.array(v.object({ part: v.string() })) }),
});

const ModelInstanceParts = v.object({
  parts: v.array(v.string()),
  instances: v.object({ part: v.array(v.pipe(v.number(), v.integer(), v.minValue(0))) }),
});

function canonicalPart(id: string, ldrawParts: ReadonlyMap<string, LdrawPartFacts>): string {
  if (!id.startsWith(LDRAW_NAMESPACE)) return id;
  return `${LDRAW_NAMESPACE}${canonicalTarget(id.slice(LDRAW_NAMESPACE.length), ldrawParts)}`;
}

function modelTrackPieces(
  model: v.InferOutput<typeof ModelInstanceParts>,
  trackParts: ReadonlySet<string>,
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
): number {
  const isTrack = model.parts.map((id) => trackParts.has(canonicalPart(id, ldrawParts)));
  return model.instances.part.filter((part) => isTrack[part] === true).length;
}

export async function attachModelTrackPieces(
  directory: string,
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const manifest: Record<string, unknown> = JSON.parse(await readFile(manifestPath, "utf8"));
  const { models, trackCatalog } = decodedOrThrow(decode(TrackInputs, manifest), manifestPath);
  const trackParts = new Set(trackCatalog.pieces.map((piece) => piece.part));
  const counted = await Promise.all(
    models.map(async (model) => {
      const path = join(directory, model.file);
      const instances = decodedOrThrow(
        decode(ModelInstanceParts, JSON.parse(await readFile(path, "utf8"))),
        path,
      );
      return { ...model, trackPieces: modelTrackPieces(instances, trackParts, ldrawParts) };
    }),
  );
  await writeFile(manifestPath, `${JSON.stringify({ ...manifest, models: counted }, null, 2)}\n`);
}
