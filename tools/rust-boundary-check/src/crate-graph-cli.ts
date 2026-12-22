import { cwd, stderr } from "node:process";
import { type GraphViolation } from "./crate-graph.ts";
import { checkWorkspace, IMPORTER_FEATURES, TREE_EDGES } from "./crate-graph-cargo.ts";
import { POLICY_NAME, readPolicy } from "./policy.ts";

function message(violation: GraphViolation, targets: ReadonlyArray<string>): string {
  const path = (crate: string, dependency: string, features = "") =>
    `cargo tree -p ${crate}${features} -e ${TREE_EDGES} ${targets.map((target) => `--target ${target}`).join(" ")} -i ${dependency}`;
  switch (violation.kind) {
    case "unclassified":
      return `workspace crate ${violation.crate} is in neither kernel nor other in ${POLICY_NAME}; every workspace crate is classified\n`;
    case "classified-twice":
      return `${POLICY_NAME} lists ${violation.crate} as both kernel and other\n`;
    case "missing":
      return `${POLICY_NAME} lists ${violation.crate} under ${violation.list}, but the workspace has no such crate\n`;
    case "kernel-exempt":
      return `${POLICY_NAME} lists kernel crate ${violation.crate} under ${violation.list}; the core names no app concept or part number\n`;
    case "proc-macro":
      return `kernel crate ${violation.crate} builds the proc-macro crate ${violation.dependency}; kernel crates build no proc-macros (${path(violation.crate, violation.dependency)})\n`;
    case "app-crate":
      return `kernel crate ${violation.crate} depends on ${violation.dependency}, a workspace crate that isn't a kernel crate in ${POLICY_NAME} (${path(violation.crate, violation.dependency)})\n`;
    case "unlisted":
      return `kernel crate ${violation.crate} depends on ${violation.dependency}, which isn't on the allowlist in ${POLICY_NAME} (${path(violation.crate, violation.dependency)})\n`;
    case "importer-app":
      return `importer crate ${violation.crate} built with ${IMPORTER_FEATURES} depends on ${violation.dependency}, an app crate in ${POLICY_NAME}; the importer builds without the plugins and their hosts (${path(violation.crate, violation.dependency, ` ${IMPORTER_FEATURES}`)})\n`;
    default: {
      const unhandled: never = violation;
      throw new Error(`unhandled violation ${String(unhandled)}`);
    }
  }
}

const { targets, violations } = checkWorkspace(cwd(), readPolicy());
for (const violation of violations) stderr.write(message(violation, targets));
if (violations.length > 0) process.exitCode = 1;
