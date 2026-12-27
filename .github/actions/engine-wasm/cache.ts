import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CACHE = ".cache/engine-wasm";
const DIST = "packages/engine-wasm/dist";
const INPUTS = [
  ".github/actions/engine-wasm",
  ".cargo",
  "Cargo.lock",
  "Cargo.toml",
  "crates",
  "packages/engine-wasm",
  "rust-toolchain",
  "rust-toolchain.toml",
  "tools/cargo-reproducible.sh",
];
const BUILD_ENV =
  /^(?:RUSTFLAGS|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|RUSTUP_TOOLCHAIN|CARGO_ENCODED_RUSTFLAGS|CARGO_BUILD_(?:RUSTFLAGS|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|TARGET)|CARGO_PROFILE_(?:RELEASE|ENGINE_WASM)_.*|CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_.*)$/u;

const WASM_HEADER = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export function engineInputFiles(root: string): ReadonlyArray<string> {
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean),
  );
  const files = new Set<string>();
  const add = (input: string): void => {
    if (tracked.has(input)) {
      files.add(input);
      return;
    }
    for (const file of tracked) {
      if (file.startsWith(`${input}/`)) files.add(file);
    }
  };
  for (const input of INPUTS) add(input);

  const scanned = new Set<string>();
  for (const file of files) {
    if (scanned.has(file)) continue;
    scanned.add(file);
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const rust = file.endsWith(".rs");
    if (!rust && posix.basename(file) !== "Cargo.toml") continue;
    const source = readFileSync(path, "utf8");
    const pattern = rust
      ? /(?:\binclude(?:_str|_bytes)?!\s*\(|#\s*\[\s*path\s*=)\s*/gu
      : /\bpath\s*=\s*/gu;
    for (const match of source.matchAll(pattern)) {
      const argument = source.slice(match.index + match[0].length);
      const literal = /^"([^"]+)"/u.exec(argument)?.[1];
      if (literal !== undefined) {
        const target = posix.normalize(posix.join(posix.dirname(file), literal));
        if (target.startsWith("../") || posix.isAbsolute(target)) {
          throw new Error(`${file} reads ${literal}, which is outside the repository`);
        }
        add(target);
      } else if (rust && !/^concat!\s*\(\s*env!\s*\(\s*"OUT_DIR"\s*\)/u.test(argument)) {
        for (const candidate of tracked) files.add(candidate);
      }
    }
  }
  return [...files].toSorted();
}

export function engineKey(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const hash = createHash("sha256");
  const add = (name: string, value: unknown): void => {
    hash.update(`${JSON.stringify([name, value])}\n`);
  };
  for (const file of engineInputFiles(root)) {
    const path = join(root, file);
    let stat: Stats;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        add(file, null);
        continue;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      add(file, [
        readlinkSync(path),
        existsSync(path) && statSync(path).isFile() ? sha256(readFileSync(path)) : null,
      ]);
    } else if (stat.isFile()) {
      add(file, sha256(readFileSync(path)));
    }
  }
  const commands: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["rustc", ["-vV"]],
    ["cargo", ["-V"]],
  ];
  for (const [program, args] of commands) {
    add(program, execFileSync(program, args, { cwd: root, encoding: "utf8", env }));
  }
  add("platform", [process.platform, process.arch]);
  for (const name of Object.keys(env).toSorted()) {
    if (BUILD_ENV.test(name)) add(`env:${name}`, env[name]);
  }
  return `engine-wasm-v1-${hash.digest("hex")}`;
}

interface EngineModule {
  readonly name: string;
  readonly bytes: Buffer;
  readonly sha256: string;
}

function readModules(root: string, directory: string): ReadonlyArray<EngineModule> {
  const manifest = JSON.parse(
    readFileSync(join(root, "packages/engine-wasm/package.json"), "utf8"),
  ) as { exports: Record<string, string> };
  return Object.keys(manifest.exports).map((entry) => {
    if (!/^\.\/[^/]+\.wasm$/u.test(entry)) throw new Error(`unexpected engine export ${entry}`);
    const name = entry.slice(2);
    const path = join(root, directory, name);
    if (!lstatSync(path).isFile()) throw new Error(`${path} is not a file`);
    const bytes = readFileSync(path);
    if (!bytes.subarray(0, WASM_HEADER.length).equals(WASM_HEADER)) {
      throw new Error(`${path} is not a valid WebAssembly module`);
    }
    return { name, bytes, sha256: sha256(bytes) };
  });
}

function output(name: string, value: string): void {
  if (process.env["GITHUB_OUTPUT"]) {
    appendFileSync(process.env["GITHUB_OUTPUT"], `${name}=${value}\n`);
  }
}

function writeModules(
  root: string,
  directory: string,
  modules: ReadonlyArray<EngineModule>,
  verb: string,
): void {
  mkdirSync(join(root, directory), { recursive: true });
  for (const { name, bytes, sha256: digest } of modules) {
    writeFileSync(join(root, directory, name), bytes);
    process.stdout.write(`${verb} ${name} ${digest}\n`);
  }
}

function restore(root: string, key: string): ReadonlyArray<EngineModule> | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(root, CACHE, "manifest.json"), "utf8")) as {
      key?: string;
      modules?: Record<string, string>;
    } | null;
    const modules = readModules(root, CACHE);
    if (
      manifest?.key !== key ||
      modules.some(({ name, sha256: digest }) => manifest.modules?.[name] !== digest)
    ) {
      throw new Error("the cached modules don't match their manifest or the current inputs");
    }
    return modules;
  } catch (error) {
    process.stdout.write(
      `::warning::Rebuilding the shipped WebAssembly modules: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return undefined;
  }
}

function main(): void {
  const root = process.cwd();
  const [mode, key, hit] = process.argv.slice(2);
  const cache = join(root, CACHE);
  if (mode === "key") {
    rmSync(cache, { recursive: true, force: true });
    const current = engineKey(root);
    output("key", current);
    process.stdout.write(`${current}\n`);
    return;
  }
  if (mode !== "restore" || !key) {
    throw new Error("usage: cache.ts key | restore <key> <cache-hit>");
  }
  if (hit === "true") {
    const restored = restore(root, key);
    if (restored !== undefined) {
      writeModules(root, DIST, restored, "Restored");
      output("save", "false");
      return;
    }
  }

  rmSync(cache, { recursive: true, force: true });
  execFileSync("pnpm", ["--filter", "@brr/engine-wasm", "build"], { cwd: root, stdio: "inherit" });
  const modules = readModules(root, DIST);
  writeModules(root, CACHE, modules, "Built");
  writeFileSync(
    join(cache, "manifest.json"),
    `${JSON.stringify({
      key,
      modules: Object.fromEntries(modules.map(({ name, sha256: digest }) => [name, digest])),
    })}\n`,
  );
  output("save", hit === "true" ? "false" : "true");
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
