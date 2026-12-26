import type { CompiledGlb, ImportResult, RefusedConnectorRecord } from "@brr/import";
import type { PartConnectors } from "@brr/catalog";
import { COMPILER_PROTOCOL, type BundleLod } from "@brr/schema/bundle";
import { contentSha256, type IAssetCache } from "@brr/storage";
import { importPartCredits } from "./custom-part-credits.ts";
import type { ImportPartCredits } from "../credits/credits-view.ts";

export interface CompiledUndrawnParts {
  readonly partIds: ReadonlyArray<string>;
  readonly compiled: ReadonlyArray<CompiledGlb>;
  readonly connectors: ReadonlyArray<PartConnectors | null>;
  readonly refusedConnectorRecords: ReadonlyArray<RefusedConnectorRecord>;
  readonly credits: ImportPartCredits;
}

type TypedArray =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | Float32Array
  | Float64Array;

interface TypedArrayTag {
  readonly typedArray: string;
  readonly offset: number;
  readonly length: number;
}

const TYPED_ARRAYS = {
  Uint8Array,
  Int8Array,
  Uint16Array,
  Int16Array,
  Uint32Array,
  Int32Array,
  Float32Array,
  Float64Array,
} as const;

const HEADER_BYTES = 8;
const ALIGNMENT = 8;
const CACHE_VERSION = 1;

function aligned(length: number): number {
  return Math.ceil(length / ALIGNMENT) * ALIGNMENT;
}

function isTypedArray(value: unknown): value is TypedArray {
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}

function typedArrayName(array: TypedArray): string {
  return Object.entries(TYPED_ARRAYS).find(([, Kind]) => array instanceof Kind)?.[0] ?? "";
}

function isTag(value: unknown): value is TypedArrayTag {
  return (
    typeof value === "object" &&
    value !== null &&
    "typedArray" in value &&
    "offset" in value &&
    "length" in value
  );
}

function encode(value: CompiledUndrawnParts): Uint8Array {
  const blobs: TypedArray[] = [];
  let offset = 0;
  const json = JSON.stringify(value, (_key, field: unknown) => {
    if (!isTypedArray(field)) return field;
    const tag: TypedArrayTag = {
      typedArray: typedArrayName(field),
      offset,
      length: field.length,
    };
    blobs.push(field);
    offset += aligned(field.byteLength);
    return tag;
  });
  const text = new TextEncoder().encode(json);
  const start = aligned(HEADER_BYTES + text.length);
  const out = new Uint8Array(start + offset);
  const view = new DataView(out.buffer);
  view.setUint32(0, CACHE_VERSION, true);
  view.setUint32(4, text.length, true);
  out.set(text, HEADER_BYTES);
  let at = start;
  for (const blob of blobs) {
    out.set(new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength), at);
    at += aligned(blob.byteLength);
  }
  return out;
}

function decode(bytes: Uint8Array): CompiledUndrawnParts | null {
  if (bytes.length < HEADER_BYTES) return null;
  const copy = bytes.slice();
  const view = new DataView(copy.buffer);
  if (view.getUint32(0, true) !== CACHE_VERSION) return null;
  const length = view.getUint32(4, true);
  const start = aligned(HEADER_BYTES + length);
  if (start > copy.length) return null;
  try {
    const text = new TextDecoder().decode(copy.subarray(HEADER_BYTES, HEADER_BYTES + length));
    const parsed: unknown = JSON.parse(text, (_key, field: unknown) => {
      if (!isTag(field)) return field;
      const Kind = TYPED_ARRAYS[field.typedArray as keyof typeof TYPED_ARRAYS];
      if (Kind === undefined) throw new RangeError(`unknown typed array ${field.typedArray}`);
      return new Kind(copy.buffer, start + field.offset, field.length);
    });
    return parsed as CompiledUndrawnParts;
  } catch {
    return null;
  }
}

export function compiledUndrawnParts(result: ImportResult): CompiledUndrawnParts {
  return {
    partIds: result.partIds,
    compiled: result.compiled,
    connectors: result.connectors,
    refusedConnectorRecords: result.report.refusedConnectorRecords,
    credits: importPartCredits(result.report),
  };
}

export async function undrawnCacheKey(
  compiler: string,
  bundleVersion: string,
  lod: BundleLod,
  sections: string,
): Promise<string> {
  const digest = await contentSha256(new TextEncoder().encode(sections));
  return `undrawn-parts/${COMPILER_PROTOCOL}/${compiler}/${bundleVersion}/${lod}/${digest}`;
}

export async function cachedUndrawnParts(
  cache: IAssetCache,
  key: string,
): Promise<CompiledUndrawnParts | null> {
  const bytes = await cache.get(key).catch(() => undefined);
  return bytes === undefined ? null : decode(bytes);
}

export function keepUndrawnParts(cache: IAssetCache, key: string, parts: CompiledUndrawnParts) {
  void cache.put(key, encode(parts)).catch(() => undefined);
}
