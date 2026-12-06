import { execFileSync } from "node:child_process";
import {
  kernelViolations,
  treePackages,
  type CrateGraph,
  type GraphViolation,
  type KernelPolicy,
  type PackageFacts,
} from "./crate-graph.ts";

export const TREE_EDGES = "normal,build";
export const BUILDER_TARGETS = [
  "x86_64-unknown-linux-gnu",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "wasm32-unknown-unknown",
  "wasm32-wasip1",
];

const OUTPUT_LIMIT_BYTES = 1 << 28;
const HOST_LINE = /^host: (\S+)$/mu;

export interface WorkspaceCheck {
  readonly targets: ReadonlyArray<string>;
  readonly violations: ReadonlyArray<GraphViolation>;
}

function run(command: string, args: ReadonlyArray<string>, cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: "utf8", maxBuffer: OUTPUT_LIMIT_BYTES });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isProcMacro(target: unknown): boolean {
  return isRecord(target) && listOf(target["kind"]).includes("proc-macro");
}

function checkedTargets(workspace: string): ReadonlyArray<string> {
  const host = HOST_LINE.exec(run("rustc", ["-vV"], workspace))?.[1];
  if (host === undefined) throw new Error("rustc -vV names no host target");
  return [...new Set([host, ...BUILDER_TARGETS])];
}

function workspacePackages(workspace: string): Pick<CrateGraph, "members" | "packages"> {
  const metadata: unknown = JSON.parse(
    run("cargo", ["metadata", "--format-version", "1", "--locked"], workspace),
  );
  const memberIds = new Set(listOf(isRecord(metadata) ? metadata["workspace_members"] : undefined));
  const members: string[] = [];
  const packages = new Map<string, PackageFacts>();
  for (const entry of listOf(isRecord(metadata) ? metadata["packages"] : undefined)) {
    if (!isRecord(entry)) continue;
    const name = entry["name"];
    if (typeof name !== "string") continue;
    if (memberIds.has(entry["id"])) members.push(name);
    const known = packages.get(name);
    packages.set(name, {
      workspace: entry["source"] === null || known?.workspace === true,
      procMacro: listOf(entry["targets"]).some(isProcMacro) || known?.procMacro === true,
    });
  }
  if (members.length === 0) throw new Error("cargo metadata listed no workspace members");
  return { members, packages };
}

function treeOf(workspace: string, crate: string, targets: ReadonlyArray<string>) {
  const targetFlags = targets.flatMap((target) => ["--target", target]);
  return treePackages(
    run(
      "cargo",
      [
        "tree",
        "--package",
        crate,
        "--edges",
        TREE_EDGES,
        ...targetFlags,
        "--prefix",
        "none",
        "--locked",
      ],
      workspace,
    ),
  );
}

export function checkWorkspace(workspace: string, policy: KernelPolicy): WorkspaceCheck {
  const targets = checkedTargets(workspace);
  const { members, packages } = workspacePackages(workspace);
  const present = new Set(members);
  const trees = new Map<string, ReadonlyArray<string>>();
  for (const crate of policy.kernel) {
    if (present.has(crate)) trees.set(crate, treeOf(workspace, crate, targets));
  }
  return { targets, violations: kernelViolations(policy, { members, packages, trees }) };
}
