import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stderr } from "node:process";
import {
  kernelViolations,
  treePackages,
  type GraphViolation,
  type KernelPolicy,
  type PackageFacts,
} from "./crate-graph.ts";

const POLICY_FILE = new URL("../kernel-crates.json", import.meta.url);
const POLICY_NAME = "tools/rust-boundary-check/kernel-crates.json";
const OUTPUT_LIMIT_BYTES = 1 << 28;
const TREE_EDGES = "normal,build";
const WASM_TARGETS = ["wasm32-unknown-unknown", "wasm32-wasip1"];
const HOST_LINE = /^host: (\S+)$/mu;

function cargo(args: ReadonlyArray<string>): string {
  return execFileSync("cargo", args, { encoding: "utf8", maxBuffer: OUTPUT_LIMIT_BYTES });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function names(value: unknown, field: string): ReadonlyArray<string> {
  const items = listOf(value);
  const found = items.filter((item): item is string => typeof item === "string");
  if (!Array.isArray(value) || found.length !== items.length) {
    throw new Error(`${POLICY_NAME}: ${field} must be a list of crate names`);
  }
  return found;
}

function readPolicy(): KernelPolicy {
  const parsed: unknown = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
  if (!isRecord(parsed)) throw new Error(`${POLICY_NAME} must hold an object`);
  return {
    kernel: names(parsed["kernel"], "kernel"),
    allowed: names(parsed["allowed"], "allowed"),
  };
}

function isProcMacro(target: unknown): boolean {
  return isRecord(target) && listOf(target["kind"]).includes("proc-macro");
}

function packageFacts(): Map<string, PackageFacts> {
  const metadata: unknown = JSON.parse(cargo(["metadata", "--format-version", "1", "--locked"]));
  const facts = new Map<string, PackageFacts>();
  for (const entry of listOf(isRecord(metadata) ? metadata["packages"] : undefined)) {
    if (!isRecord(entry)) continue;
    const name = entry["name"];
    if (typeof name !== "string") continue;
    const known = facts.get(name);
    facts.set(name, {
      workspace: entry["source"] === null || known?.workspace === true,
      procMacro: listOf(entry["targets"]).some(isProcMacro) || known?.procMacro === true,
    });
  }
  if (facts.size === 0) throw new Error("cargo metadata listed no packages");
  return facts;
}

function hostTarget(): string {
  const version = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const host = HOST_LINE.exec(version)?.[1];
  if (host === undefined) throw new Error("rustc -vV names no host target");
  return host;
}

const targets = [hostTarget(), ...WASM_TARGETS];
const targetFlags = targets.flatMap((target) => ["--target", target]);

function treeOf(crate: string): ReadonlyArray<string> {
  return treePackages(
    cargo([
      "tree",
      "--package",
      crate,
      "--edges",
      TREE_EDGES,
      ...targetFlags,
      "--prefix",
      "none",
      "--locked",
    ]),
  );
}

function pathHint(crate: string, dependency: string): string {
  return `cargo tree -p ${crate} -e ${TREE_EDGES} ${targetFlags.join(" ")} -i ${dependency}`;
}

function message(violation: GraphViolation): string {
  switch (violation.kind) {
    case "missing-kernel":
      return `${POLICY_NAME} lists ${violation.crate} as a kernel crate, but the workspace has no such crate\n`;
    case "proc-macro":
      return `kernel crate ${violation.crate} builds the proc-macro crate ${violation.dependency}; kernel crates build no proc-macros (${pathHint(violation.crate, violation.dependency)})\n`;
    case "app-crate":
      return `kernel crate ${violation.crate} depends on ${violation.dependency}, a workspace crate that isn't a kernel crate in ${POLICY_NAME} (${pathHint(violation.crate, violation.dependency)})\n`;
    case "unlisted":
      return `kernel crate ${violation.crate} depends on ${violation.dependency}, which isn't on the allowlist in ${POLICY_NAME} (${pathHint(violation.crate, violation.dependency)})\n`;
    default: {
      const unhandled: never = violation;
      throw new Error(`unhandled violation ${String(unhandled)}`);
    }
  }
}

const policy = readPolicy();
const facts = packageFacts();
const trees = new Map<string, ReadonlyArray<string>>();
for (const crate of policy.kernel) {
  if (facts.get(crate)?.workspace === true) trees.set(crate, treeOf(crate));
}
const violations = kernelViolations(policy, facts, trees);
for (const violation of violations) stderr.write(message(violation));
if (violations.length > 0) process.exitCode = 1;
