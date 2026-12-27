import { spawnSync } from "node:child_process";
import { argv, env, stdout } from "node:process";
import { REPO_ROOT } from "./git.ts";
import { packagesInShard, shardFrom, testedPackages } from "./packages.ts";

const { TEST_SHARD: dealt, ...unsharded } = env;
const [base] = argv.slice(2);
if (base === undefined) throw new Error("usage: package-tests.ts <base commit>");

const tested = testedPackages(base);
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
