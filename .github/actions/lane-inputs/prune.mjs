import { execFileSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const directory = ".turbo/cache";
const plan = JSON.parse(
  execFileSync(
    join("node_modules", ".bin", "turbo"),
    [
      "run",
      "build",
      "shadow-library:check",
      "library-connectors:records",
      "library-connectors:extractor",
      "--filter=@brr/asset-pipeline",
      "--dry=json",
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
  ),
);

const current = new Set();
for (const task of plan.tasks) {
  if (task.command === "<NONEXISTENT>") continue;
  if (typeof task.hash !== "string" || !/^[0-9a-f]{16}$/u.test(task.hash)) {
    throw new Error(`turbo lists no valid hash for ${task.taskId}`);
  }
  current.add(task.hash);
}
if (current.size === 0) throw new Error("turbo's dry run lists no build tasks");

const files = readdirSync(directory);
for (const file of files) {
  if (!current.has(file.slice(0, 16))) rmSync(join(directory, file), { recursive: true });
}
const kept = readdirSync(directory).length;
process.stdout.write(`kept ${kept} of ${files.length} turbo cache files\n`);
