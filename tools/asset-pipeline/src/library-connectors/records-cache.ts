import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as v from "valibot";
import type { PackedFiles } from "./cache.ts";

const Listing = v.looseObject({
  part: v.string(),
  path: v.string(),
  connectivity: v.nullable(v.string()),
  connectors: v.nullable(v.string()),
});
const Entry = v.nullable(v.object({ file: v.string() }));
const Index = v.object({ parts: v.record(v.string(), Entry) });
const Root = v.object({
  connectivity: v.object({ file: v.string() }),
  connectors: v.object({ file: v.string() }),
});
const LISTING = /^parts-\d+-of-\d+\.jsonl$/u;
const PACKAGES = ["connectivity", "connectors"] as const;

function content(files: PackedFiles, name: string): Buffer {
  const found = files.get(name);
  if (found === undefined) throw new Error(`cached connector records lack ${name}`);
  return found;
}

export async function readListings(
  build: string,
): Promise<ReadonlyArray<v.InferOutput<typeof Listing>>> {
  const listings: v.InferOutput<typeof Listing>[] = [];
  for (const file of (await readdir(build)).filter((name) => LISTING.test(name)).toSorted()) {
    for (const line of (await readFile(join(build, file), "utf8")).split("\n")) {
      if (line !== "") listings.push(v.parse(Listing, JSON.parse(line)));
    }
  }
  return listings;
}

export async function restoreUnchangedRecords(
  build: string,
  cached: PackedFiles,
  changed: ReadonlySet<string>,
  present: ReadonlySet<string>,
): Promise<void> {
  const listings = v.parse(
    v.array(Listing),
    JSON.parse(content(cached, "listings.json").toString("utf8")),
  );
  const root = v.parse(
    Root,
    JSON.parse(content(cached, "output/library-connectors.json").toString("utf8")),
  );
  const indexes = {
    connectivity: v.parse(
      Index,
      JSON.parse(content(cached, `output/${root.connectivity.file}`).toString("utf8")),
    ),
    connectors: v.parse(
      Index,
      JSON.parse(content(cached, `output/${root.connectors.file}`).toString("utf8")),
    ),
  };
  for (const pkg of PACKAGES) await mkdir(join(build, pkg), { recursive: true });
  const kept: string[] = [];
  const writes: Array<() => Promise<void>> = [];
  for (const listing of listings) {
    const name = listing.path.slice(listing.path.lastIndexOf("/") + 1).toLowerCase();
    if (!present.has(listing.path) || changed.has(name)) continue;
    kept.push(JSON.stringify(listing));
    for (const pkg of PACKAGES) {
      const file = listing[pkg];
      if (file === null) continue;
      const entry = indexes[pkg].parts[listing.part];
      if (entry === undefined || entry === null)
        throw new Error(`cached connector records lack ${listing.part}`);
      const bytes = content(cached, `output/${entry.file}`);
      let raw = bytes.toString("utf8");
      if (pkg === "connectors") {
        const record = v.parse(v.record(v.string(), v.unknown()), JSON.parse(raw));
        delete record["sectionVocabulary"];
        raw = JSON.stringify(record);
      }
      writes.push(async () => {
        await mkdir(dirname(join(build, file)), { recursive: true });
        await writeFile(join(build, file), raw);
      });
    }
  }
  for (let at = 0; at < writes.length; at += 64) {
    await Promise.all(writes.slice(at, at + 64).map((write) => write()));
  }
  await writeFile(join(build, "parts-0-of-1.jsonl"), kept.map((line) => `${line}\n`).join(""));
}
