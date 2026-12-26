import type { CatalogPackFiles } from "@brr/schema/bundle";
import type * as v from "valibot";
import { EACH_BUNDLE_FILE_READ_AFRESH, type BundleFileReads } from "./bundle-file-reads.ts";

const HEX_RADIX = 16;
const BYTE_HEX_DIGITS = 2;

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(HEX_RADIX).padStart(BYTE_HEX_DIGITS, "0")).join(
    "",
  );
}

export class BundleFileReadsOnce implements BundleFileReads {
  private readonly parsedTexts = new Map<string, unknown>();
  private readonly decodedValues = new WeakMap<object, Map<v.GenericSchema, unknown>>();
  private readonly parsedLists = new WeakSet<object>();
  private readonly unpacking = new Map<string, Promise<CatalogPackFiles>>();

  constructor(private readonly afresh: BundleFileReads = EACH_BUNDLE_FILE_READ_AFRESH) {}

  parsed(text: string): unknown {
    if (this.parsedTexts.has(text)) return this.parsedTexts.get(text);
    const value = this.kept(this.afresh.parsed(text));
    if (Array.isArray(value)) this.parsedLists.add(value);
    this.parsedTexts.set(text, value);
    return value;
  }

  decoded<const TSchema extends v.GenericSchema>(
    schema: TSchema,
    value: unknown,
    path: string,
  ): v.InferOutput<TSchema> {
    if (typeof value !== "object" || value === null || !this.keeps(value)) {
      return this.afresh.decoded(schema, value, path);
    }
    const known = this.decodedValues.get(value) ?? new Map<v.GenericSchema, unknown>();
    this.decodedValues.set(value, known);
    if (known.has(schema)) return known.get(schema) as v.InferOutput<TSchema>;
    const decoded = this.kept(this.afresh.decoded(schema, value, path));
    known.set(schema, decoded);
    return decoded;
  }

  async unpacked(packed: ArrayBuffer, path: string): Promise<CatalogPackFiles> {
    const key = await sha256Hex(packed);
    const known = this.unpacking.get(key);
    if (known) return known;
    const unpacking = this.afresh.unpacked(packed, path);
    this.unpacking.set(key, unpacking);
    unpacking.catch(() => {
      if (this.unpacking.get(key) === unpacking) this.unpacking.delete(key);
    });
    return unpacking;
  }

  private keeps(value: object): boolean {
    return Array.isArray(value) ? this.parsedLists.has(value) : Object.isFrozen(value);
  }

  private kept<T>(value: T): T {
    const waiting: unknown[] = [value];
    while (waiting.length > 0) {
      const next = waiting.pop();
      if (typeof next !== "object" || next === null || Object.isFrozen(next)) continue;
      if (!Array.isArray(next)) Object.freeze(next);
      for (const inner of Array.isArray(next) ? next : Object.values(next)) {
        if (typeof inner === "object" && inner !== null) waiting.push(inner);
      }
    }
    return value;
  }
}
