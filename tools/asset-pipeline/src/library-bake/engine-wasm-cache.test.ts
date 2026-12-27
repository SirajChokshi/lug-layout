import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engineInputFiles, engineKey } from "../../../../.github/actions/engine-wasm/cache.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const SCRIPT = join(repoRoot, ".github/actions/engine-wasm/cache.ts");
const MODULES = ["brick-compile.wasm", "brick-layout.wasm", "brick-sim.wasm"];
const WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

let root = "";

function write(file: string, content: string | Buffer): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function run(...args: string[]) {
  write("output.txt", "");
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env["PATH"] ?? ""}`,
      GITHUB_OUTPUT: join(root, "output.txt"),
    },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    output: readFileSync(join(root, "output.txt"), "utf8"),
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "engine-wasm-cache-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  write(".gitignore", ".cache/\ndist\noutput.txt\nbin/\n");
  write(
    "packages/engine-wasm/package.json",
    JSON.stringify({
      exports: Object.fromEntries(MODULES.map((name) => [`./${name}`, `./dist/${name}`])),
    }),
  );
  write("crates/engine/src/lib.rs", 'const DATA: &str = include_str!("../../../data.txt");\n');
  write("data.txt", "data");
  write("rust-toolchain.toml", readFileSync(join(repoRoot, "rust-toolchain.toml")));
  write("README.md", "unrelated");
  write(
    "bin/pnpm",
    `#!${process.execPath}
const fs = require("node:fs");
if (fs.existsSync("fail-build")) process.exit(7);
fs.mkdirSync("packages/engine-wasm/dist", { recursive: true });
for (const name of ${JSON.stringify(MODULES)}) {
  fs.writeFileSync("packages/engine-wasm/dist/" + name, Buffer.from(${JSON.stringify([...WASM])}));
}
`,
  );
  chmodSync(join(root, "bin/pnpm"), 0o755);
  execFileSync("git", ["add", "."], { cwd: root });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the shared WebAssembly engine cache", () => {
  it("changes its key when engine sources, included data, configuration or compiler flags change", () => {
    const initial = engineKey(root);
    write("README.md", "changed");
    expect(engineKey(root)).toBe(initial);
    expect(engineKey(root, { ...process.env, RUSTFLAGS: "-C opt-level=1" })).not.toBe(initial);

    for (const file of [
      "crates/engine/src/lib.rs",
      "data.txt",
      "Cargo.toml",
      "Cargo.lock",
      ".cargo/config.toml",
      "rust-toolchain.toml",
      "packages/engine-wasm/src/publish.ts",
      "tools/cargo-reproducible.sh",
      ".github/actions/engine-wasm/cache.ts",
    ]) {
      const path = join(root, file);
      let before: Buffer | undefined;
      try {
        before = readFileSync(path);
      } catch {
        before = undefined;
      }
      write(file, Buffer.concat([before ?? Buffer.alloc(0), Buffer.from("\n# changed\n")]));
      expect({ file, changed: engineKey(root) !== initial }).toEqual({ file, changed: true });
      if (before === undefined) rmSync(path);
      else write(file, before);
      expect(engineKey(root)).toBe(initial);
    }
  });

  it("covers every engine module and the workflow uses one shared action in each consuming job", () => {
    const inputs = new Set(engineInputFiles(repoRoot));
    for (const file of [
      "crates/brick-compile-wasm/src/lib.rs",
      "crates/brick-layout-wasm/src/lib.rs",
      "crates/brick-sim-wasm/src/lib.rs",
    ]) {
      expect(inputs.has(file)).toBe(true);
    }
    const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
    const jobs = workflow.split(/\n(?= {2}[a-z0-9-]+:\n)/u);
    for (const job of ["held-out", "library-bake", "compile-parity", "track-geometry-parity"]) {
      const body = jobs.find((part) => part.startsWith(`  ${job}:\n`));
      expect(body).toContain("uses: ./.github/actions/engine-wasm");
      expect(body).not.toContain("run: pnpm --filter @brr/engine-wasm build");
    }
    const action = readFileSync(join(repoRoot, ".github/actions/engine-wasm/action.yml"), "utf8");
    expect(action).toContain(
      "if: ${{ github.ref == 'refs/heads/main' && steps.engine.outputs.save == 'true' }}",
    );
    expect(action).not.toContain("restore-keys:");
  });

  it("builds all three modules on a miss and restores identical modules on a hit", () => {
    const key = engineKey(root);
    expect(run("key").output).toBe(`key=${key}\n`);
    const built = run("restore", key, "false");
    expect(built.status).toBe(0);
    expect(built.output).toBe("save=true\n");

    rmSync(join(root, "packages/engine-wasm/dist"), { recursive: true });
    write("fail-build", "");
    const restored = run("restore", key, "true");
    expect(restored.status).toBe(0);
    expect(restored.output).toBe("save=false\n");
    for (const name of MODULES) {
      expect(readFileSync(join(root, "packages/engine-wasm/dist", name))).toEqual(WASM);
    }
  });

  it.each(["corrupted", "missing", "different key", "invalid manifest"])(
    "rebuilds when the cached build is %s",
    (problem) => {
      const key = engineKey(root);
      expect(run("restore", key, "false").status).toBe(0);
      const cached = join(root, ".cache/engine-wasm/brick-layout.wasm");
      if (problem === "corrupted") {
        writeFileSync(cached, Buffer.concat([WASM, Buffer.from([0, 1, 0])]));
      } else if (problem === "missing") {
        rmSync(cached);
      } else if (problem === "different key") {
        const path = join(root, ".cache/engine-wasm/manifest.json");
        const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
        writeFileSync(path, JSON.stringify({ ...manifest, key: "other" }));
      } else {
        writeFileSync(join(root, ".cache/engine-wasm/manifest.json"), "null");
      }
      rmSync(join(root, "packages/engine-wasm/dist"), { recursive: true });
      const rebuilt = run("restore", key, "true");
      expect(rebuilt.status).toBe(0);
      expect(rebuilt.stdout).toContain("::warning::Rebuilding");
      expect(rebuilt.output).toBe("save=false\n");
      for (const name of MODULES) {
        expect(readFileSync(join(root, "packages/engine-wasm/dist", name))).toEqual(WASM);
      }
    },
  );

  it("fails and saves nothing when the build fails", () => {
    write("fail-build", "");
    const result = run("restore", engineKey(root), "false");
    expect(result.status).not.toBe(0);
    expect(result.output).toBe("");
  });
});
