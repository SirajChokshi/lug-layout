import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const saved = ".cache/web-checks";
const turboCache = ".turbo/cache";

function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

if (process.argv[2] === "restore") {
  for (const file of files(join(saved, "turbo"))) {
    copy(file, join(turboCache, file.slice(join(saved, "turbo").length + 1)));
  }
  for (const file of files(join(saved, "typescript"))) {
    copy(file, file.slice(join(saved, "typescript").length + 1));
  }
} else if (process.argv[2] === "save") {
  const plan = JSON.parse(
    execFileSync(
      join("node_modules", ".bin", "turbo"),
      [
        "run",
        "typecheck",
        "build",
        "//#lint",
        "//#lint:boundaries",
        "//#check:strip-only",
        "//#format:check",
        "--dry=json",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
    ),
  );
  rmSync(saved, { recursive: true, force: true });
  mkdirSync(saved, { recursive: true });
  const selected = new Set(
    plan.tasks
      .filter(
        (task) =>
          task.task === "typecheck" ||
          task.taskId === "@brr/web#build" ||
          task.taskId === "@brr/engine-wasm#build" ||
          task.taskId === "@brr/catalog-api#build" ||
          task.taskId.startsWith("//#"),
      )
      .map((task) => task.hash),
  );
  if (existsSync(turboCache)) {
    for (const file of readdirSync(turboCache)) {
      if (selected.has(file.slice(0, 16))) {
        copy(join(turboCache, file), join(saved, "turbo", file));
      }
    }
  }
  const incremental = execFileSync(
    "git",
    ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", "*.tsbuildinfo"],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  for (const file of incremental) {
    if (!file.startsWith(".cache/") && !file.split("/").includes("node_modules")) {
      copy(file, join(saved, "typescript", file));
    }
  }
} else {
  throw new Error("usage: cache.mjs restore|save");
}
