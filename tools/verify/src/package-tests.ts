import { spawnSync } from "node:child_process";
import { argv, env, stdout } from "node:process";
import { output, REPO_ROOT } from "./git.ts";
import { CLIENT_PACKAGE, packagesInShard, shardFrom } from "./packages.ts";

interface DryRun {
  readonly tasks: ReadonlyArray<{
    readonly task: string;
    readonly package: string;
    readonly command: string;
  }>;
}

const NO_SCRIPT = "<NONEXISTENT>";
const { TEST_SHARD: dealt, ...unsharded } = env;
const [base] = argv.slice(2);
if (base === undefined) throw new Error("usage: package-tests.ts <base commit>");

const plan = JSON.parse(
  output("pnpm", [
    "exec",
    "turbo",
    "run",
    "test",
    `--filter=...[${base}]`,
    `--filter=!${CLIENT_PACKAGE}`,
    "--dry=json",
  ]),
) as DryRun;
const tested = plan.tasks
  .filter(({ task, command }) => task === "test" && command !== NO_SCRIPT)
  .map((task) => task.package);
const mine = packagesInShard(tested, shardFrom(dealt));
stdout.write(`tests to run in ${tested.length} packages, ${mine.length} of them in this job\n`);
if (mine.length > 0) {
  const run = spawnSync(
    "pnpm",
    ["exec", "turbo", "run", "test", "--concurrency=1", ...mine.map((name) => `--filter=${name}`)],
    { cwd: REPO_ROOT, env: unsharded, stdio: "inherit" },
  );
  process.exitCode = run.status ?? 1;
}
