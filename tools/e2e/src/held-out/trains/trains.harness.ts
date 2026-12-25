import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { openBundle } from "../bundle.ts";
import { countFromEnvironment } from "../environment.ts";
import { seedFrom } from "../run-seed.ts";
import { runTrains, trainsMarkdown } from "./train-harness.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const BUNDLE_ROOT =
  process.env["HELD_OUT_BUNDLE"] ?? join(REPO_ROOT, "tools/asset-pipeline/dist/bundle");
const CACHE_ROOT = join(REPO_ROOT, ".cache/held-out");
const RECORDS_ROOT = join(REPO_ROOT, ".cache/library-bake");
const LIBRARY_CONNECTORS_ROOT = join(REPO_ROOT, "tools/asset-pipeline/dist/library-connectors");
const DEFAULT_TRAINS_PER_KIND = 1;
const HARNESS_TIMEOUT_MS = 3_600_000;

it(
  "generates trains from pools read off the pinned library and imports each in custom-train mode",
  async () => {
    const seed = seedFrom(process.env["HELD_OUT_SEED"]);
    const trainsPerKind = countFromEnvironment("HELD_OUT_TRAINS_PER_KIND", DEFAULT_TRAINS_PER_KIND);
    process.stdout.write(
      `held-out trains seed ${seed} (HELD_OUT_SEED=${seed} HELD_OUT_PART=trains reproduces it)\n`,
    );
    const bundle = await openBundle(BUNDLE_ROOT, RECORDS_ROOT, LIBRARY_CONNECTORS_ROOT);
    const results = join(CACHE_ROOT, "results");
    const builds = join(results, `seed-${seed}`);
    await mkdir(builds, { recursive: true });
    const trains = await runTrains(bundle, REPO_ROOT, CACHE_ROOT, builds, seed, trainsPerKind);
    const report = trainsMarkdown(trains, seed);
    await writeFile(join(results, `trains-seed-${seed}.md`), report);
    const summary = process.env["GITHUB_STEP_SUMMARY"];
    if (summary) await appendFile(summary, `${report}\n`);
    process.stdout.write(`${report}\n`);
    expect(
      trains.outcomes.flatMap(({ train }) =>
        train.problems.map((problem) => `${train.name}: ${problem}`),
      ),
      "every generated train is sound: nothing overlaps, each planned wheelset meets its rail, each negative misses",
    ).toEqual([]);
    expect(
      trains.outcomes.flatMap(({ train, failures }) =>
        failures.map((failure) => `${train.name}: ${failure}`),
      ),
      "generated trains use only official library parts, so each must import cleanly",
    ).toEqual([]);
    expect(
      trains.outcomes.flatMap(({ train, mismatches }) =>
        mismatches.map((mismatch) => `${train.name}: ${mismatch}`),
      ),
      "an imported train keeps the generator's instance order, parts and positions, which its expected outcome indexes",
    ).toEqual([]);
  },
  HARNESS_TIMEOUT_MS,
);
