import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STUD_LDU } from "@brr/math";
import { expect, it } from "vitest";
import { acceptanceMarkdown, runAcceptance } from "./acceptance.ts";
import { collisions } from "./assembly.ts";
import { openBundle } from "./bundle.ts";
import { checkInput, type ConnectorMemo, type InputChecks } from "./checks.ts";
import { fetchPinned, formatOf, readCorpus } from "./corpus.ts";
import {
  blockPools,
  generateBuilds,
  modulePair,
  type BlockPools,
  type GeneratedKind,
} from "./generator.ts";
import { importsWithinLimit, type LimitedOutcome } from "./import-limit.ts";
import { cachingFetch, type HeldOutInput } from "./import-path.ts";
import { poolCandidates } from "./pool-candidates.ts";
import { markdownReport, partCoverage, type CheckedInput, type InputSet } from "./report.ts";
import { seedFrom } from "./run-seed.ts";
import { inBatchOrder } from "./trains/batch-lanes.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CORPUS = fileURLToPath(new URL("../../held-out/corpus.json", import.meta.url));
const BUNDLE_ROOT =
  process.env["HELD_OUT_BUNDLE"] ?? join(REPO_ROOT, "tools/asset-pipeline/dist/bundle");
const CACHE_ROOT = join(REPO_ROOT, ".cache/held-out");
const RECORDS_ROOT = join(REPO_ROOT, ".cache/library-bake");
const LIBRARY_CONNECTORS_ROOT = join(REPO_ROOT, "tools/asset-pipeline/dist/library-connectors");
const DEFAULT_BUILDS_PER_KIND = 4;
const DEFAULT_IMPORT_LIMIT_SECONDS = 60;
const HARNESS_TIMEOUT_MS = 3_600_000;
const MS_PER_SECOND = 1000;
const CUSTOM_MODULE = "packages/import/test-data/terrain-module.ldr";
const SQUARE_MODULE_LDU = 640;

const SET_OF_KIND: Readonly<Record<GeneratedKind, InputSet>> = {
  "MILS-style module": "generated MILS-style modules",
  modular: "generated modulars",
  "small MOC": "generated small MOCs",
};

function importLimitFromEnvironment(): number {
  const given = process.env["HELD_OUT_IMPORT_LIMIT_SECONDS"];
  if (given === undefined || given === "") return DEFAULT_IMPORT_LIMIT_SECONDS;
  const limit = Number(given);
  if (!(limit > 0)) throw new Error(`HELD_OUT_IMPORT_LIMIT_SECONDS ${given} is not a time limit`);
  return limit;
}

function revision(): string {
  const sha = process.env["GITHUB_SHA"];
  if (sha) return sha.slice(0, 12);
  return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: REPO_ROOT })
    .toString()
    .trim();
}

function bareBaseplate(pools: BlockPools): string {
  const square = pools.baseplates.find(
    (block) =>
      block.width * STUD_LDU === SQUARE_MODULE_LDU && block.depth * STUD_LDU === SQUARE_MODULE_LDU,
  );
  if (!square) throw new Error("the bundle has no square module baseplate");
  return `0 Bare baseplate\n0 Name: baseplate.ldr\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 ${square.reference}\n`;
}

interface Detail {
  readonly input: string;
  readonly set: InputSet;
  readonly checks: InputChecks;
  readonly importSeconds: number;
}

interface Input {
  readonly set: InputSet;
  readonly label: string;
  readonly input: HeldOutInput;
}

function detailJson(details: ReadonlyArray<Detail>): string {
  return JSON.stringify(
    details.map(({ input, set, checks, importSeconds }) => ({
      input,
      set,
      importSeconds,
      outcomes: Object.fromEntries(checks.outcomes),
      skippedAndReported: checks.skippedAndReported,
      connectorSources: Object.fromEntries(checks.connectorSources),
      drawnInstances: checks.drawnInstances,
    })),
    null,
    2,
  );
}

it(
  "runs the pinned held-out corpus and freshly generated builds through the import worker path and the editor's checks",
  async () => {
    const started = performance.now();
    const seed = seedFrom(process.env["HELD_OUT_SEED"]);
    process.stdout.write(`held-out generator seed ${seed} (HELD_OUT_SEED=${seed} reproduces it)\n`);
    const bundle = await openBundle(BUNDLE_ROOT, RECORDS_ROOT, LIBRARY_CONNECTORS_ROOT);
    const ldrawCache = join(CACHE_ROOT, "ldraw");
    const fetchUrl = cachingFetch(ldrawCache);
    const importLimitSeconds = importLimitFromEnvironment();
    const roots = {
      bundle: BUNDLE_ROOT,
      ldrawCache,
      records: RECORDS_ROOT,
      libraryConnectors: LIBRARY_CONNECTORS_ROOT,
    };
    const imports = Array.from({ length: Math.max(1, availableParallelism()) }, () =>
      importsWithinLimit(roots, importLimitSeconds),
    );
    const memo: ConnectorMemo = new Map();
    const checked: CheckedInput[] = [];
    const details: Detail[] = [];
    const unsound: string[] = [];

    const corpus = await readCorpus(CORPUS);
    const inputs: Input[] = [];
    for (const file of corpus) {
      const format = formatOf(file);
      inputs.push({
        set: format === "studio" ? "corpus, Studio" : "corpus, LDraw",
        label: file.url,
        input: {
          name: decodeURIComponent(basename(new URL(file.url).pathname)),
          format,
          bytes: await fetchPinned(file, join(CACHE_ROOT, "corpus")),
        },
      });
    }

    const perKind = Number(process.env["HELD_OUT_BUILDS_PER_KIND"] ?? DEFAULT_BUILDS_PER_KIND);
    const pools = blockPools(
      await poolCandidates(bundle, fetchUrl),
      bundle.colors,
      bundle.producedColors,
    );
    const encoder = new TextEncoder();
    const builds = join(CACHE_ROOT, "results", `seed-${seed}`);
    await mkdir(builds, { recursive: true });
    for (const build of generateBuilds(pools, seed, perKind)) {
      await writeFile(join(builds, build.name), build.text);
      inputs.push(
        {
          set: SET_OF_KIND[build.kind],
          label: build.name,
          input: { name: build.name, format: "ldraw", bytes: encoder.encode(build.text) },
        },
        {
          set: "generated copies with a doubled part",
          label: `${build.name} doubled`,
          input: {
            name: build.name,
            format: "ldraw",
            bytes: encoder.encode(build.collidingText),
          },
        },
      );
      if (collisions(build.assembly) !== 0) unsound.push(`${build.name}: parts collide`);
      if (collisions(build.collidingAssembly) < 1)
        unsound.push(`${build.name} doubled: no collision`);
    }

    const completed = new Map<number, { outcome: LimitedOutcome; seconds: number }>();
    let checking: Promise<void> = Promise.resolve();
    const flush = async (): Promise<void> => {
      for (;;) {
        const index = checked.length;
        const input = inputs[index];
        const result = completed.get(index);
        if (!input || !result) return;
        completed.delete(index);
        const { outcome, seconds } = result;
        const checks = await checkInput(outcome, bundle, memo);
        checked.push({
          set: input.set,
          checks,
          importSeconds: seconds,
          importFinished: outcome.kind !== "unfinished",
          bakedFromRecords:
            outcome.kind === "imported"
              ? (outcome.result.report.records?.bakedFromRecords ?? 0)
              : 0,
          timings: outcome.kind === "imported" ? outcome.result.report.timings : null,
          compilerStartMs: outcome.kind === "imported" ? outcome.compilerStartMs : null,
        });
        details.push({ input: input.label, set: input.set, checks, importSeconds: seconds });
        process.stdout.write(`${input.set}: ${checked.length} inputs checked\n`);
      }
    };
    try {
      await inBatchOrder(
        inputs.map((entry, index) => ({ entry, index })),
        imports.map((lane) => async ({ entry, index }) => {
          const result = await lane.run(entry.input);
          completed.set(index, result);
          checking = checking.then(flush);
          await checking;
        }),
      );
    } finally {
      await Promise.all(imports.map((lane) => lane.close()));
    }

    const pair = modulePair(pools, seed);
    for (const model of [pair.subject, pair.renamedSubject, pair.partner]) {
      await writeFile(join(builds, model.names.file), model.text);
    }
    const acceptance = await runAcceptance({
      bundle,
      fetchUrl,
      pair,
      customModuleName: basename(CUSTOM_MODULE),
      customModuleText: await readFile(join(REPO_ROOT, CUSTOM_MODULE), "utf8"),
      bareBaseplate: bareBaseplate(pools),
      repoRoot: REPO_ROOT,
    });

    const report = markdownReport(
      {
        coverage: partCoverage(memo.values()),
        revision: revision(),
        bundleVersion: bundle.version,
        ldraw: `${bundle.source.repo}@${bundle.source.commit.slice(0, 7)}`,
        seed,
        corpusFiles: corpus.length,
        elapsedSeconds: Math.round((performance.now() - started) / MS_PER_SECOND),
        importLimitSeconds,
        recordsIndex: bundle.recordsIndex,
        threadStartsMs: imports.flatMap((lane) => lane.threadStartsMs()),
      },
      checked,
    ).concat("\n", acceptanceMarkdown(acceptance));
    const results = join(CACHE_ROOT, "results");
    await mkdir(results, { recursive: true });
    await writeFile(join(results, `seed-${seed}.md`), report);
    await writeFile(join(results, `seed-${seed}.detail.json`), detailJson(details));
    const summary = process.env["GITHUB_STEP_SUMMARY"];
    if (summary) await appendFile(summary, `${report}\n`);
    process.stdout.write(`${report}\n`);
    expect(
      details
        .filter(({ set }) => set.startsWith("generated"))
        .flatMap(({ input, checks }) =>
          checks.outcomes.get("import")?.kind === "pass" ? [] : [input],
        ),
      "generated builds use only bundle parts, so each must import cleanly",
    ).toEqual([]);
    expect(unsound, "a generated build collides nowhere, and its doubled copy somewhere").toEqual(
      [],
    );
    expect(
      acceptance.scenarioProblems,
      "the acceptance pair engages every pin in a hole with no collision only when aligned; one stud forward or back, at least one pin collides or misses a hole",
    ).toEqual([]);
    expect(
      bundle.recordsIndex !== null && checked.every((input) => input.bakedFromRecords === 0),
      "with precompiled records pinned, some input bakes its pinned parts from them",
    ).toBe(false);
  },
  HARNESS_TIMEOUT_MS,
);
