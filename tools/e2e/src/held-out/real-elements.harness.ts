import { randomInt } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crosswalkMaps } from "@brr/catalog";
import { realElementsOf, type RealElements } from "@brr/client";
import { expect, it } from "vitest";
import { openBundleParts } from "./bundle.ts";
import { blockPools, generateBuilds, modulePair, showModule } from "./generator.ts";
import { cachingFetch } from "./import-path.ts";
import { poolCandidates } from "./pool-candidates.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BUNDLE_ROOT =
  process.env["HELD_OUT_BUNDLE"] ?? join(REPO_ROOT, "tools/asset-pipeline/dist/bundle");
const CACHE_ROOT = join(REPO_ROOT, ".cache/held-out");
const SEED_RANGE = 2 ** 31;
const BUILDS_PER_KIND = 4;
const SHOW_MODULES = 4;
const MODULE_PAIRS = 3;
const PAIR_ATTEMPTS = 40;
const HARNESS_TIMEOUT_MS = 600_000;
const PART_LINE = "1";
const COLOR_FIELD = 1;
const FILE_FIELD = 14;
const OPAQUE = 255;

interface ElementLine {
  readonly part: string;
  readonly ldrawColor: number;
  readonly quantity: number;
}

function seedFromEnvironment(): number {
  const given = process.env["HELD_OUT_SEED"];
  if (given === undefined || given === "") return randomInt(SEED_RANGE);
  const seed = Number(given);
  if (!Number.isInteger(seed) || seed < 0) throw new Error(`HELD_OUT_SEED ${given} is not a seed`);
  return seed;
}

function elementLines(name: string, text: string, ids: ReadonlyMap<string, string>): ElementLine[] {
  const lines = text.split(/\r?\n/u).map((line) => line.trim());
  const submodels = new Set(
    lines.flatMap((line) => (line.startsWith("0 FILE ") ? [line.slice("0 FILE ".length)] : [])),
  );
  return lines.flatMap((line) => {
    const fields = line.split(/\s+/u);
    if (fields[0] !== PART_LINE) return [];
    const reference = fields.slice(FILE_FIELD).join(" ");
    if (submodels.has(reference)) return [];
    const part = ids.get(reference.toLowerCase());
    if (part === undefined) throw new Error(`${name} places ${reference}, which the bundle lacks`);
    return [{ part, ldrawColor: Number(fields[COLOR_FIELD]), quantity: 1 }];
  });
}

function notAllProduced(name: string, result: RealElements) {
  return {
    name,
    level: result.level,
    relative: result.relative.map(({ part, ldrawColor }) => `${part} in ${ldrawColor}`),
    neverProduced: result.neverProduced.map(({ part, ldrawColor }) => `${part} in ${ldrawColor}`),
    unverifiable: result.unverifiable.map(({ part, reason }) => `${part}: ${reason}`),
  };
}

it(
  "every model the generator makes, of every kind, as a show module and as both halves of a module pair, is made only of parts in colours Rebrickable lists that exact part as produced in",
  async () => {
    const seed = seedFromEnvironment();
    process.stdout.write(`real elements seed ${seed} (HELD_OUT_SEED=${seed})\n`);
    const bundle = await openBundleParts(BUNDLE_ROOT);
    const pools = blockPools(
      await poolCandidates(bundle, cachingFetch(join(CACHE_ROOT, "ldraw"))),
      bundle.colors,
      bundle.producedColors,
    );
    const crosswalk = crosswalkMaps(bundle.elements.crosswalk, [...bundle.parts.values()]);
    const ids = new Map(
      [...bundle.parts.values()].map((part) => [
        part.path.replace(/^parts\//u, "").toLowerCase(),
        part.id,
      ]),
    );
    const models: Array<readonly [string, string]> = generateBuilds(
      pools,
      seed,
      BUILDS_PER_KIND,
    ).map((build) => [build.name, build.text]);
    for (let index = 0; index < SHOW_MODULES; index++) {
      const module = showModule(pools, (seed + index) % SEED_RANGE, "held-out");
      models.push([module.name, module.text]);
    }
    let pairs = 0;
    for (let attempt = 0; pairs < MODULE_PAIRS && attempt < PAIR_ATTEMPTS; attempt++) {
      let pair;
      try {
        pair = modulePair(pools, (seed + attempt) % SEED_RANGE);
      } catch {
        continue;
      }
      pairs++;
      for (const half of [pair.subject, pair.partner, pair.solidPartner]) {
        models.push([half.names.file, half.text]);
      }
    }
    const translucent = new Set(
      bundle.colors.filter((color) => color.alpha < OPAQUE).map((color) => color.code),
    );
    const failures = [];
    let parts = 0;
    let clear = 0;
    for (const [name, text] of models) {
      const lines = elementLines(name, text, ids);
      parts += lines.length;
      clear += lines.filter((line) => translucent.has(line.ldrawColor)).length;
      const result = realElementsOf(lines, crosswalk, bundle.elements.existence);
      if (result.level !== "real" || result.relative.length > 0) {
        failures.push(notAllProduced(name, result));
      }
    }
    process.stdout.write(
      `${models.length} models, ${parts} parts, ${clear} of them in a translucent colour\n`,
    );

    expect(pairs).toBe(MODULE_PAIRS);
    expect(failures).toEqual([]);
  },
  HARNESS_TIMEOUT_MS,
);
