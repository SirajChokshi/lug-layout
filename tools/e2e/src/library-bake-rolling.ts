import { LibraryBakeBucket, LibraryBakeIndex, PartRolling } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { open } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { decodedFile } from "./decoded-file.ts";

export const LIBRARY_BAKE_INDEX_FILE = "library-bake.json";
const GLB_PREFIX_BYTES = 20;
const GLB_JSON_LENGTH_OFFSET = 12;

const GlbExtras = v.object({ extras: v.optional(v.object({ rolling: v.optional(PartRolling) })) });

export const GeometryRails = v.object({
  rails: v.array(
    v.object({
      part: v.string(),
      railHeads: v.array(v.object({ from: v.string(), to: v.string() })),
    }),
  ),
});

export async function servedRolling(path: string): Promise<PartRolling | undefined> {
  const file = await open(path);
  try {
    const prefix = new Uint8Array(GLB_PREFIX_BYTES);
    await file.read(prefix, 0, GLB_PREFIX_BYTES, 0);
    const length = new DataView(prefix.buffer).getUint32(GLB_JSON_LENGTH_OFFSET, true);
    const json = new Uint8Array(length);
    await file.read(json, 0, length, GLB_PREFIX_BYTES);
    const document = decodedOrThrow(
      decode(GlbExtras, JSON.parse(new TextDecoder().decode(json))),
      path,
    );
    return document.extras?.rolling;
  } finally {
    await file.close();
  }
}

export function libraryBakeIndex(bake: string): Promise<LibraryBakeIndex> {
  return decodedFile(LibraryBakeIndex, join(bake, LIBRARY_BAKE_INDEX_FILE));
}

export function libraryBakeBucket(bake: string, file: string): Promise<LibraryBakeBucket> {
  return decodedFile(LibraryBakeBucket, join(bake, file));
}

export async function bakedRolling(
  bake: string,
  partIds: ReadonlySet<string>,
): Promise<ReadonlyMap<string, PartRolling>> {
  const found = new Map<string, PartRolling>();
  for (const bucketFile of (await libraryBakeIndex(bake)).buckets) {
    for (const [id, part] of Object.entries((await libraryBakeBucket(bake, bucketFile)).parts)) {
      if (!partIds.has(id)) continue;
      const rolling = await servedRolling(join(bake, part.glb));
      if (rolling !== undefined) found.set(id, rolling);
    }
  }
  return found;
}
