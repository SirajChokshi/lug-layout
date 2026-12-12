import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { checkWorkspace } from "./crate-graph-cargo.ts";

const CARGO_TIMEOUT_MS = 60_000;
const TOOLCHAIN_PIN = fileURLToPath(new URL("../../../rust-toolchain.toml", import.meta.url));
const workspaces: string[] = [];

function workspaceOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "kernel-graph-"));
  workspaces.push(root);
  copyFileSync(TOOLCHAIN_PIN, join(root, "rust-toolchain.toml"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  execFileSync("cargo", ["generate-lockfile", "--offline"], { cwd: root, stdio: "ignore" });
  return root;
}

function crate(name: string, extra = ""): Record<string, string> {
  return {
    [`${name}/Cargo.toml`]: `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${extra}`,
    [`${name}/src/lib.rs`]: "",
  };
}

afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

describe("checkWorkspace", () => {
  it(
    "fails a kernel crate whose proc-macro dependency only macOS builds, whatever host runs the check",
    () => {
      const root = workspaceOf({
        "Cargo.toml": '[workspace]\nresolver = "2"\nmembers = ["kernel", "serde_derive"]\n',
        ...crate(
          "kernel",
          '\n[target.\'cfg(target_os = "macos")\'.dependencies]\nserde_derive = { path = "../serde_derive" }\n',
        ),
        ...crate("serde_derive", "\n[lib]\nproc-macro = true\n"),
      });
      const policy = {
        kernel: ["kernel"],
        other: ["serde_derive"],
        allowed: [],
        app: [],
        importer: [],
        partNumbers: [],
      };
      expect(checkWorkspace(root, policy).violations).toEqual([
        { kind: "proc-macro", crate: "kernel", dependency: "serde_derive" },
      ]);
    },
    CARGO_TIMEOUT_MS,
  );

  it(
    "reads the importer without its default features, so an app crate behind one passes and a plain dependency fails",
    () => {
      const root = workspaceOf({
        "Cargo.toml": '[workspace]\nresolver = "2"\nmembers = ["switched", "wired", "track"]\n',
        ...crate(
          "switched",
          '\n[features]\ndefault = ["track"]\ntrack = ["dep:track"]\n\n[dependencies]\ntrack = { path = "../track", optional = true }\n',
        ),
        ...crate("wired", '\n[dependencies]\ntrack = { path = "../track" }\n'),
        ...crate("track"),
      });
      const policy = {
        kernel: [],
        other: ["switched", "wired", "track"],
        allowed: [],
        app: ["track"],
        importer: ["switched", "wired"],
        partNumbers: [],
      };
      expect(checkWorkspace(root, policy).violations).toEqual([
        { kind: "importer-app", crate: "wired", dependency: "track" },
      ]);
    },
    CARGO_TIMEOUT_MS,
  );
});
