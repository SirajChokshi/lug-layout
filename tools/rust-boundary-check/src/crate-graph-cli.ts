import { readFileSync } from "node:fs";
import { cwd, stderr } from "node:process";
import { type GraphViolation, type KernelPolicy } from "./crate-graph.ts";
import { checkWorkspace, TREE_EDGES } from "./crate-graph-cargo.ts";

const POLICY_FILE = new URL("../kernel-crates.json", import.meta.url);
const POLICY_NAME = "tools/rust-boundary-check/kernel-crates.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function names(value: unknown, field: string): ReadonlyArray<string> {
  const items: unknown[] = Array.isArray(value) ? value : [];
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
    other: names(parsed["other"], "other"),
    allowed: names(parsed["allowed"], "allowed"),
  };
}

function message(violation: GraphViolation, targets: ReadonlyArray<string>): string {
  const path = (crate: string, dependency: string) =>
    `cargo tree -p ${crate} -e ${TREE_EDGES} ${targets.map((target) => `--target ${target}`).join(" ")} -i ${dependency}`;
  switch (violation.kind) {
    case "unclassified":
      return `workspace crate ${violation.crate} is in neither kernel nor other in ${POLICY_NAME}; every workspace crate is classified\n`;
    case "classified-twice":
      return `${POLICY_NAME} lists ${violation.crate} as both kernel and other\n`;
    case "missing":
      return `${POLICY_NAME} lists ${violation.crate} under ${violation.list}, but the workspace has no such crate\n`;
    case "proc-macro":
      return `kernel crate ${violation.crate} builds the proc-macro crate ${violation.dependency}; kernel crates build no proc-macros (${path(violation.crate, violation.dependency)})\n`;
    case "app-crate":
      return `kernel crate ${violation.crate} depends on ${violation.dependency}, a workspace crate that isn't a kernel crate in ${POLICY_NAME} (${path(violation.crate, violation.dependency)})\n`;
    case "unlisted":
      return `kernel crate ${violation.crate} depends on ${violation.dependency}, which isn't on the allowlist in ${POLICY_NAME} (${path(violation.crate, violation.dependency)})\n`;
    default: {
      const unhandled: never = violation;
      throw new Error(`unhandled violation ${String(unhandled)}`);
    }
  }
}

const { targets, violations } = checkWorkspace(cwd(), readPolicy());
for (const violation of violations) stderr.write(message(violation, targets));
if (violations.length > 0) process.exitCode = 1;
