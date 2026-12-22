import { isAbsolute, relative, resolve } from "node:path";
import { argv, cwd, stderr } from "node:process";
import { readCrates } from "./crate-sources.ts";
import { crateViolations, type BoundaryViolation } from "./scan.ts";

function message(violation: BoundaryViolation): string {
  const at = `${relative(cwd(), violation.path)}:${violation.line}`;
  const shown = relative(cwd(), violation.reads) || ".";
  return isAbsolute(violation.reads)
    ? `${at} reads ${shown} through ${violation.through}, which isn't inside a crate under crates/\n`
    : `${at} builds ${violation.reads} (${violation.through}), which the check can't prove stays inside a crate under crates/\n`;
}

const cratesRoot = resolve(argv[2] ?? "crates");
let reported = 0;
for (const crate of await readCrates(cratesRoot)) {
  for (const violation of crateViolations(crate, cratesRoot)) {
    stderr.write(message(violation));
    reported++;
  }
}
if (reported > 0) process.exitCode = 1;
