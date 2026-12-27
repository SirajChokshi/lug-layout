import type { RecordPackRef } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as v from "valibot";
import { byCodePoints } from "../code-point-order.ts";
import { contentAddressedName } from "../publish.ts";

export const RECORD_PACKS = "tools/asset-pipeline/record-packs.json";

export const RecordPackGroup = v.strictObject({
  parts: v.array(v.string()),
  outsideBundle: v.array(v.string()),
});
export type RecordPackGroup = v.InferOutput<typeof RecordPackGroup>;

export const RecordPackGroups = v.record(
  v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/u)),
  RecordPackGroup,
);
export type RecordPackGroups = v.InferOutput<typeof RecordPackGroups>;

export async function readRecordPackGroups(repoRoot: string): Promise<RecordPackGroups> {
  return decodedOrThrow(
    decode(
      RecordPackGroups,
      JSON.parse(await readFile(join(repoRoot, RECORD_PACKS), "utf8")),
      RECORD_PACKS,
    ),
    `${RECORD_PACKS} is invalid`,
  );
}

export async function writeRecordPacks(
  out: string,
  extension: string,
  groups: ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
  packed: (parts: ReadonlyArray<string>) => Promise<Uint8Array>,
): Promise<{ readonly packs?: ReadonlyArray<RecordPackRef> }> {
  const packs: RecordPackRef[] = [];
  for (const [name, parts] of groups.toSorted(([a], [b]) => byCodePoints(a, b))) {
    if (parts.length === 0) continue;
    const bytes = await packed(parts);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const file = contentAddressedName(`packs/${name}${extension}`, digest);
    await mkdir(dirname(join(out, file)), { recursive: true });
    await writeFile(join(out, file), bytes);
    packs.push({ file, parts });
  }
  return packs.length === 0 ? {} : { packs };
}
