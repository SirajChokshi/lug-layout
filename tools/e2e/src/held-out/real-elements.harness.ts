import { randomInt } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crosswalkMaps } from "@brr/catalog";
import { realElementsOf, type RealElements } from "@brr/client";
import type { FetchFunction } from "@brr/import";
import { expect, it } from "vitest";
import { openBundle, type Bundle } from "./bundle.ts";
import { blockPools, generateBuilds, modulePair, showModule } from "./generator.ts";
import { cachingFetch, importThroughWorkerPath } from "./import-path.ts";
import { poolCandidates } from "./pool-candidates.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BUNDLE_ROOT =
  process.env["HELD_OUT_BUNDLE"] ?? join(REPO_ROOT, "tools/asset-pipeline/dist/bundle");
const CACHE_ROOT = join(REPO_ROOT, ".cache/held-out");
const RECORDS_ROOT = join(REPO_ROOT, ".cache/library-bake");
const LIBRARY_CONNECTORS_ROOT = join(REPO_ROOT, "tools/asset-pipeline/dist/library-connectors");
const SEED_RANGE = 2 ** 31;
const BUILDS_PER_KIND = 4;
const SHOW_MODULES = 4;
const MODULE_PAIRS = 3;
const PAIR_ATTEMPTS = 40;
const HARNESS_TIMEOUT_MS = 600_000;
const OPAQUE = 255;
const DRAWN_PART_KINDS: ReadonlySet<string> = new Set(["bundle", "compiled", "custom"]);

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

async function importedLines(
  bundle: Bundle,
  fetchUrl: FetchFunction,
  name: string,
  text: string,
): Promise<ElementLine[]> {
  const outcome = await importThroughWorkerPath(bundle, fetchUrl, {
    name,
    format: "ldraw",
    bytes: new TextEncoder().encode(text),
  });
  if (outcome.kind === "threw") throw new Error(`${name} did not import: ${outcome.message}`);
  if (outcome.kind === "rejected")
    throw new Error(`${name} was refused: ${outcome.surfacedMessage}`);
  const { report, partIds, partIndex, ldrawColor, instanceCount } = outcome.result;
  const undrawn = report.parts.filter((part) => !DRAWN_PART_KINDS.has(part.kind));
  if (undrawn.length > 0) {
    throw new Error(`${name} left parts undrawn: ${undrawn.map((part) => part.kind).join(", ")}`);
  }
  const lines = new Map<string, ElementLine>();
  for (let instance = 0; instance < instanceCount; instance++) {
    const part = partIds[partIndex[instance] ?? 0];
    if (part === undefined) throw new Error(`${name} draws a part outside its part list`);
    const color = ldrawColor[instance] ?? 0;
    const key = `${part} ${color}`;
    lines.set(key, { part, ldrawColor: color, quantity: (lines.get(key)?.quantity ?? 0) + 1 });
  }
  return [...lines.values()];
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
    const bundle = await openBundle(BUNDLE_ROOT, RECORDS_ROOT, LIBRARY_CONNECTORS_ROOT);
    const fetchUrl = cachingFetch(join(CACHE_ROOT, "ldraw"));
    const pools = blockPools(
      await poolCandidates(bundle, fetchUrl),
      bundle.colors,
      bundle.producedColors,
    );
    const crosswalk = crosswalkMaps(bundle.elements.crosswalk, [...bundle.parts.values()]);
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
      const lines = await importedLines(bundle, fetchUrl, name, text);
      for (const { ldrawColor, quantity } of lines) {
        parts += quantity;
        if (translucent.has(ldrawColor)) clear += quantity;
      }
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
