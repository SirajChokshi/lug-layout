import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, writeFile } from "node:fs/promises";
import type * as v from "valibot";

export type PinCheck = "written" | "matches" | "differs";

export function decodeJsonFile<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  bytes: Uint8Array,
  label: string,
): v.InferOutput<TSchema> {
  return decodedOrThrow(decode(schema, JSON.parse(new TextDecoder().decode(bytes))), label);
}

export function pinText(pin: unknown): string {
  return `${JSON.stringify(pin, null, 2)}\n`;
}

export async function writeOrCheckPin<const TSchema extends v.GenericSchema>(
  path: string,
  schema: TSchema,
  rebuilt: v.InferOutput<TSchema>,
  check: boolean,
): Promise<PinCheck> {
  const text = pinText(rebuilt);
  if (!check) {
    await writeFile(path, text);
    return "written";
  }
  const bytes = await readFile(path);
  decodeJsonFile(schema, bytes, path);
  return bytes.toString("utf8") === text ? "matches" : "differs";
}
