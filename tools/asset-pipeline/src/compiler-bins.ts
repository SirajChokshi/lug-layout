import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const built = new Set<string>();

export function buildCompilerBins(...bins: ReadonlyArray<string>): void {
  const missing = bins.filter((bin) => !built.has(bin));
  if (missing.length === 0) return;
  const result = spawnSync(
    "cargo",
    [
      "build",
      "--release",
      "--quiet",
      "-p",
      "brick-compile-cli",
      ...missing.flatMap((bin) => ["--bin", bin]),
    ],
    { cwd: REPO_ROOT, stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error(`building ${missing.join(", ")} exited with ${result.status ?? result.signal}`);
  }
  for (const bin of missing) built.add(bin);
}

export function runCompilerBin(bin: string, args: ReadonlyArray<string>): void {
  const result = spawnSync(
    "cargo",
    ["run", "--release", "--quiet", "-p", "brick-compile-cli", "--bin", bin, "--", ...args],
    { cwd: REPO_ROOT, stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error(`${bin} ${args.join(" ")} exited with ${result.status ?? result.signal}`);
  }
}
