import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type * as v from "valibot";

type PinCheck = "written" | "matches" | "differs";

export function decodeJsonFile<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  bytes: Uint8Array,
  label: string,
): v.InferOutput<TSchema> {
  return decodedOrThrow(decode(schema, JSON.parse(new TextDecoder().decode(bytes))), label);
}

export async function readDecoded<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  path: string,
): Promise<v.InferOutput<TSchema>> {
  return decodeJsonFile(schema, await readFile(path), path);
}

function pinText(pin: unknown): string {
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

export interface PinReport {
  readonly summary: string;
  readonly source: string;
  readonly command: string;
}

export async function reportPin<const TSchema extends v.GenericSchema>(
  repoRoot: string,
  file: string,
  schema: TSchema,
  rebuilt: v.InferOutput<TSchema>,
  check: boolean,
  { summary, source, command }: PinReport,
): Promise<void> {
  const outcome = await writeOrCheckPin(join(repoRoot, file), schema, rebuilt, check);
  if (outcome === "differs") {
    process.stderr.write(`${file} differs from ${source} (${summary}); run ${command}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `${outcome === "written" ? `wrote ${file}` : `${file} matches`}: ${summary}\n`,
  );
}
