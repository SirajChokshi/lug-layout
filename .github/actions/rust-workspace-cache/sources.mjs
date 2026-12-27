import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";

const [mode, ...directories] = process.argv.slice(2);
const manifestName = "rust-sources.json";
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 26 })
  .split("\0")
  .filter(Boolean);

const current = {};
for (const file of files) {
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    current[file] = `link:${readlinkSync(file)}`;
  } else if (stat.isFile()) {
    current[file] = createHash("sha256").update(readFileSync(file)).digest("hex");
  }
}

function subdirectories(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function invalidate(directory, manifest) {
  const changed = new Set();
  if (manifest) {
    for (const file of new Set([...Object.keys(manifest), ...Object.keys(current)])) {
      if (manifest[file] !== current[file]) changed.add(file);
    }
  }
  if (manifest && changed.size === 0) return;

  const root = process.cwd();
  const isChanged = (path) => changed.has(relative(root, resolve(root, path)));
  const globalChange = [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "tools/cargo-reproducible.sh",
  ].some((file) => changed.has(file));

  const visit = (dir) => {
    for (const name of subdirectories(dir)) {
      const path = join(dir, name);
      if (name !== "build") {
        visit(path);
        continue;
      }
      for (const pkg of subdirectories(path)) {
        const prefix = `crates/${pkg}/`;
        const workspace =
          existsSync(join(prefix, "Cargo.toml")) ||
          (manifest && Object.hasOwn(manifest, `${prefix}Cargo.toml`));
        if (!workspace) continue;
        const packageChanged = [...changed].some((file) => file.startsWith(prefix));
        for (const hash of subdirectories(join(path, pkg))) {
          const unit = join(path, pkg, hash);
          if (!existsSync(join(unit, "fingerprint"))) continue;
          const scriptOutput = join(unit, "run", "stdout");
          const out = join(unit, "out");
          let dependencies = [];
          if (existsSync(scriptOutput)) {
            dependencies = readFileSync(scriptOutput, "utf8")
              .split("\n")
              .map((line) => /^cargo::?rerun-if-changed=(.*)$/.exec(line)?.[1])
              .filter((value) => value !== undefined)
              .map((value) => resolve(root, prefix, value));
          } else if (existsSync(out)) {
            for (const dep of readdirSync(out).filter((file) => file.endsWith(".d"))) {
              for (const line of readFileSync(join(out, dep), "utf8").split("\n")) {
                if (line.endsWith(":") && !line.startsWith("# env-dep:")) {
                  dependencies.push(resolve(root, line.slice(0, -1)));
                }
              }
            }
          }
          const stale =
            !manifest ||
            globalChange ||
            (dependencies.length === 0
              ? packageChanged
              : dependencies.some(
                  (dependency) =>
                    isChanged(dependency) ||
                    (existsSync(scriptOutput) &&
                      [...changed].some((file) =>
                        resolve(root, file).startsWith(dependency + "/"),
                      )),
                ));
          if (stale) rmSync(unit, { recursive: true, force: true });
        }
      }
    }
  };
  visit(directory);
}

if (mode === "restore") {
  for (const directory of directories) {
    const path = join(directory, manifestName);
    invalidate(directory, existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
  }
  const paths = directories.map((directory) => join(directory, manifestName));
  const manifests = paths.every((path) => existsSync(path))
    ? paths.map((path) => JSON.parse(readFileSync(path, "utf8")))
    : [];
  let reused = 0;
  if (manifests.length > 0) {
    const now = new Date();
    for (const file of Object.keys(current)) {
      if (lstatSync(file).isSymbolicLink()) continue;
      const same = manifests.every((manifest) => manifest[file] === current[file]);
      const time = same ? new Date(946684800000) : now;
      utimesSync(file, time, time);
      if (same) reused += 1;
    }
  }
  process.stdout.write(
    `Reusing timestamps for ${reused} of ${Object.keys(current).length} tracked files.\n`,
  );
} else if (mode === "save") {
  const content = JSON.stringify(current);
  for (const directory of directories) {
    if (!existsSync(directory)) mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, manifestName), content);
  }
} else {
  throw new Error("usage: rust-sources.mjs restore|save <target directory>...");
}
