import { decodeCatalogPack, type CatalogPackFiles } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import type * as v from "valibot";

export interface BundleFileReads {
  parsed(text: string): unknown;
  decoded<const TSchema extends v.GenericSchema>(
    schema: TSchema,
    value: unknown,
    path: string,
  ): v.InferOutput<TSchema>;
  unpacked(packed: ArrayBuffer, path: string): Promise<CatalogPackFiles>;
}

async function gunzipped(bytes: ArrayBuffer, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  try {
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new Error(`${path} isn't a whole gzip-compressed catalog pack`, { cause: error });
  }
}

export const EACH_BUNDLE_FILE_READ_AFRESH: BundleFileReads = {
  parsed: (text) => JSON.parse(text) as unknown,
  decoded: (schema, value, path) => decodedOrThrow(decode(schema, value), path),
  unpacked: async (packed, path) =>
    decodedOrThrow(decodeCatalogPack(await gunzipped(packed, path)), path),
};

let installed = EACH_BUNDLE_FILE_READ_AFRESH;

export function installBundleFileReads(reads: BundleFileReads): void {
  installed = reads;
}

export function bundleFileReads(): BundleFileReads {
  return installed;
}

export function decodedBundleJson<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  text: string,
  path: string,
): v.InferOutput<TSchema> {
  return installed.decoded(schema, installed.parsed(text), path);
}
