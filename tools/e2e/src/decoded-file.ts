import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile } from "node:fs/promises";
import type * as v from "valibot";

export async function decodedFile<TSchema extends v.GenericSchema>(
  schema: TSchema,
  path: string,
): Promise<v.InferOutput<TSchema>> {
  return decodedOrThrow(decode(schema, JSON.parse(await readFile(path, "utf8"))), path);
}
