import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";

const HAND_EDITED_WORLDS_DIRECTORY = join("packages", "test-fixtures", "hand-edited-worlds");
const SOURCES_FILE = "sources.json";
const WORLD_EXTENSION = ".brr.zip";
const STARTER_MANIFEST = "manifest.json";

const HandEditedWorldSources = v.strictObject({
  madeBy: v.string(),
  worlds: v.array(
    v.strictObject({
      file: v.string(),
      from: v.string(),
      edited: v.string(),
      sha256: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/u)),
    }),
  ),
});

const StarterManifest = v.object({
  format: v.literal("brr.world"),
  name: v.string(),
});

async function starterName(repoRoot: string, starter: string): Promise<string> {
  const manifest = join(repoRoot, starter, STARTER_MANIFEST);
  return v.parse(StarterManifest, JSON.parse(await readFile(manifest, "utf8"))).name;
}

export async function renderHandEditedWorldsAttribution(
  repoRoot: string,
  directory = HAND_EDITED_WORLDS_DIRECTORY,
): Promise<string> {
  const root = join(repoRoot, directory);
  const { madeBy, worlds } = v.parse(
    HandEditedWorldSources,
    JSON.parse(await readFile(join(root, SOURCES_FILE), "utf8")),
  );
  const listed = new Set(worlds.map((world) => world.file));
  const unlisted = (await readdir(root)).filter(
    (name) => name.endsWith(WORLD_EXTENSION) && !listed.has(name),
  );
  if (unlisted.length > 0) {
    throw new Error(`${join(directory, SOURCES_FILE)} doesn't list ${unlisted.join(", ")}`);
  }
  const rows: string[] = [];
  for (const world of worlds) {
    const sha256 = createHash("sha256")
      .update(await readFile(join(root, world.file)))
      .digest("hex");
    if (sha256 !== world.sha256) {
      throw new Error(
        `${join(directory, world.file)} has SHA-256 ${sha256}, not the ${world.sha256} ${SOURCES_FILE} records`,
      );
    }
    rows.push(`| \`${join(directory, world.file)}\` | ${world.edited} | \`${world.sha256}\` |`);
  }
  const starters: string[] = [];
  for (const starter of new Set(worlds.map((world) => world.from))) {
    starters.push(`${await starterName(repoRoot, starter)} starter (\`${starter}\`)`);
  }
  const from = new Intl.ListFormat("en", { type: "conjunction" }).format(starters);
  return [
    "## Hand-edited worlds",
    "",
    `World archives ${madeBy} made by exporting this repository's own ${from} and editing its manifest and shards, to open worlds that name parts, track, trains or numbers this app's catalog lacks. They hold no third-party content and are under this repository's terms.`,
    "",
    "| File | What was edited | SHA-256 |",
    "|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
