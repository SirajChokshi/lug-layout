import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const ERRATA_BINARY = "omr-errata";
const PART_USES_BINARY = "omr-part-uses";
const ERRATA_LISTING = "models.json";
const OUTPUT_LIMIT = 1 << 30;

export interface ErrataInputs {
  readonly palette: string;
  readonly omrErrata: string;
  readonly omr: string;
  readonly fixtures: string;
  readonly out: string;
}

export interface CorrectedModel {
  readonly name: string;
  readonly path: string;
}

export type LineEdit = { readonly color: number } | { readonly part: string };

const ErrataListing = v.array(v.object({ name: v.string(), file: v.string() }));

const PartUseLine = v.object({ line: v.number(), text: v.string() });

const PartUse = v.object({
  part: v.string(),
  color: v.number(),
  quantity: v.number(),
  inherited: v.boolean(),
  lines: v.array(PartUseLine),
});

const ModelUses = v.object({ name: v.string(), uses: v.array(PartUse) });

const UsesOutput = v.object({
  models: v.array(ModelUses),
  sameComponents: v.array(v.array(v.string())),
});

const RewriteOutput = v.object({ lines: v.array(v.string()) });

export type NativePartUse = v.InferOutput<typeof PartUse>;
export type NativeUses = v.InferOutput<typeof UsesOutput>;

let built = false;

function binary(name: string): string {
  if (!built) {
    const result = spawnSync(
      "cargo",
      [
        "build",
        "--release",
        "--quiet",
        "-p",
        "brick-compile-cli",
        "--bin",
        ERRATA_BINARY,
        "--bin",
        PART_USES_BINARY,
      ],
      { cwd: REPO_ROOT, stdio: "inherit" },
    );
    if (result.status !== 0) {
      throw new Error(`building the OMR errata bins exited with ${result.status ?? result.signal}`);
    }
    built = true;
  }
  return join(REPO_ROOT, "target", "release", name);
}

export async function correctedModels(inputs: ErrataInputs): Promise<ReadonlyMap<string, string>> {
  const result = spawnSync(
    binary(ERRATA_BINARY),
    [
      "--palette",
      inputs.palette,
      "--omr-errata",
      inputs.omrErrata,
      "--omr",
      inputs.omr,
      "--fixtures",
      inputs.fixtures,
      "--out",
      inputs.out,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(result.stderr.trim().replace(`${ERRATA_BINARY}: `, ""));
  }
  const listingPath = join(inputs.out, ERRATA_LISTING);
  const listing = decodedOrThrow(
    decode(ErrataListing, JSON.parse(await readFile(listingPath, "utf8"))),
    listingPath,
  );
  return new Map(listing.map(({ name, file }) => [name, join(inputs.out, file)]));
}

function partUses<TSchema extends v.GenericSchema>(
  schema: TSchema,
  request: object,
): v.InferOutput<TSchema> {
  const result = spawnSync(binary(PART_USES_BINARY), [], {
    input: JSON.stringify(request),
    encoding: "utf8",
    maxBuffer: OUTPUT_LIMIT,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr.trim().replace(`${PART_USES_BINARY}: `, ""));
  }
  return decodedOrThrow(decode(schema, JSON.parse(result.stdout)), PART_USES_BINARY);
}

export function modelPartUses(
  models: ReadonlyArray<CorrectedModel>,
  ldrawLibrary: string,
): NativeUses {
  return partUses(UsesOutput, { op: "uses", models, ldraw: ldrawLibrary });
}

export function rewrittenLines(
  edits: ReadonlyArray<{ readonly text: string } & LineEdit>,
): ReadonlyArray<string> {
  const { lines } = partUses(RewriteOutput, { op: "rewrite", lines: edits });
  if (lines.length !== edits.length) {
    throw new Error(`${PART_USES_BINARY} rewrote ${lines.length} of ${edits.length} lines`);
  }
  return lines;
}
