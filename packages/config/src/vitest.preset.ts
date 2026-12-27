import { globSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { COLLECTS_ON_THE_MAIN_THREAD, TIERS_UP_WITHIN_THE_WARM_UP } from "./allocation.ts";
import { longestFirst } from "./longest-first.ts";
import {
  testUnits,
  unitSeconds,
  unitsInShard,
  type TestShard,
  type TestUnit,
  type TestWeights,
  type UnitSeconds,
} from "./test-units.ts";

declare module "vitest" {
  interface ProvidedContext {
    testShard: TestShard;
    testUnitSeconds: UnitSeconds;
  }
}

const TESTS = "src/**/*.test.ts";
const ALLOCATION_TEST = /-allocation\.test\.ts$/u;
const EVEN: TestWeights = { parts: {}, seconds: {} };
const ALLOCATION_EXEC_ARGV = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
  ...TIERS_UP_WITHIN_THE_WARM_UP,
  COLLECTS_ON_THE_MAIN_THREAD,
];
const TEST_SHARD_VARIABLE = "TEST_SHARD";
const TEST_SHARD_FORMAT = /^(?<index>[1-9]\d*)\/(?<count>[1-9]\d*)$/u;
const TEST_SHARD_SETUP = fileURLToPath(new URL("./test-shard.ts", import.meta.url));

function testShardFrom(value: string | undefined): TestShard | null {
  if (value === undefined || value === "") return null;
  const groups = TEST_SHARD_FORMAT.exec(value)?.groups;
  const index = Number(groups?.["index"]);
  const count = Number(groups?.["count"]);
  if (groups === undefined || index > count) {
    throw new Error(
      `${TEST_SHARD_VARIABLE} is ${value}, not <index>/<count> with an index from 1 to the count`,
    );
  }
  return { index, count };
}

const testShard = testShardFrom(process.env[TEST_SHARD_VARIABLE]);

export const GENERATED_INPUTS_CHECK = fileURLToPath(
  new URL("../../../tools/asset-pipeline/src/generated-inputs.ts", import.meta.url),
);

const MATH_IMPORT = /^import\s*\{([^}]*)\}\s*from\s*(["'])@brr\/math\2;?/gm;
const SCRIPT_FILE = /\.[cm]?[jt]sx?(?:\?.*)?$/;
const IMPORT_ALIAS = /\s+as\s+/;

const localMathImports = {
  name: "brr-allocation-local-math-imports",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    const file = id.replaceAll("\\", "/");
    if (!SCRIPT_FILE.test(file) || file.includes("/node_modules/") || !code.includes("@brr/math")) {
      return null;
    }
    let changed = false;
    const transformed = code.replace(MATH_IMPORT, (statement: string, body: string) => {
      const imports: string[] = [];
      const locals: string[] = [];
      for (const entry of body.split(",")) {
        const specifier = entry.trim();
        if (specifier === "") continue;
        if (specifier.startsWith("type ")) {
          imports.push(specifier);
          continue;
        }
        const [name = "", alias] = specifier.split(IMPORT_ALIAS);
        const local = alias ?? name;
        const imported = `__brrMath_${local}`;
        imports.push(`${name} as ${imported}`);
        locals.push(`const ${local} = ${imported};`);
      }
      if (locals.length === 0) return statement;
      changed = true;
      const newlines = statement.replace(/[^\n]/g, "");
      return `import { ${imports.join(", ")} } from "@brr/math"; ${locals.join(" ")}${newlines}`;
    });
    return changed ? { code: transformed, map: null } : null;
  },
};

export const nodePreset = defineConfig({
  test: {
    environment: "node",
    include: [TESTS],
    restoreMocks: true,
  },
});

export const checkedNodePreset = defineConfig({
  test: { ...nodePreset.test, globalSetup: [GENERATED_INPUTS_CHECK] },
});

export const domPreset = defineConfig({
  test: {
    environment: "happy-dom",
    include: [TESTS],
    restoreMocks: true,
  },
});

function filesOf(units: ReadonlyArray<TestUnit>): string[] {
  return units.map(({ file }) => file);
}

export function nodeProjectsWithAllocation(
  name: string,
  execArgv: ReadonlyArray<string> = [],
  globalSetup: ReadonlyArray<string> = [],
  setupFiles: ReadonlyArray<string> = [],
  weights: TestWeights = EVEN,
) {
  const units = testUnits(globSync(TESTS).toSorted(), weights.parts);
  const here = testShard === null ? units : unitsInShard(units, weights, testShard);
  const partName = ({ file, part }: TestUnit): string =>
    `${name}-${basename(file, ".test.ts")}-${part?.index ?? 0}`;
  const partSeconds = new Map(
    here.flatMap((unit) =>
      unit.part === null ? [] : [[partName(unit), unitSeconds(unit, weights)] as const],
    ),
  );
  const whole = here.filter(({ part }) => part === null);
  const node = {
    ...nodePreset.test,
    execArgv: [...execArgv],
    globalSetup: [...globalSetup],
    setupFiles: [...setupFiles],
  };
  const allocation = {
    ...nodePreset.test,
    execArgv: ALLOCATION_EXEC_ARGV,
    globalSetup: globalSetup.filter((setup) => setup === GENERATED_INPUTS_CHECK),
    setupFiles: [...setupFiles],
  };
  const projects = [
    ...here.flatMap((unit) => {
      const { file, part } = unit;
      if (part === null) return [];
      const preset = ALLOCATION_TEST.test(file) ? allocation : node;
      return {
        ...preset,
        name: partName(unit),
        include: [file],
        setupFiles: [TEST_SHARD_SETUP, ...preset.setupFiles],
        provide: { testShard: part, testUnitSeconds: weights.unitSeconds?.[file] ?? {} },
      };
    }),
    { ...node, name, include: filesOf(whole.filter(({ file }) => !ALLOCATION_TEST.test(file))) },
    {
      ...allocation,
      name: `${name}-allocation`,
      include: filesOf(whole.filter(({ file }) => ALLOCATION_TEST.test(file))),
    },
  ];
  return defineConfig({
    test: {
      maxWorkers: "100%",
      sequence: {
        sequencer: longestFirst(
          (project, file) => partSeconds.get(project) ?? weights.seconds[file] ?? 0,
        ),
      },
      projects: projects
        .filter(({ include }) => include.length > 0)
        .map((test) =>
          test.execArgv === ALLOCATION_EXEC_ARGV ? { test, plugins: [localMathImports] } : { test },
        ),
    },
  });
}
