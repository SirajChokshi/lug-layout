import { join, relative, sep } from "node:path";
import { stderr } from "node:process";
import { fileURLToPath } from "node:url";
import { appCodeViolations, type AppCodeViolation, type ScannedCrate } from "./app-code.ts";
import { readCrates } from "./crate-sources.ts";
import { POLICY_NAME, RATCHET_NAME, readPolicy, readRatchet } from "./policy.ts";
import { crateRoles, nonTestCode } from "./scan.ts";

function message(violation: AppCodeViolation): string {
  switch (violation.kind) {
    case "part-number":
      return `${violation.path}:${violation.line} names "${violation.text}", one part or set: connections come from each part's own geometry, so read the fact from the part's data (.cursor/rules/real-world-compatibility.mdc)\n`;
    case "app-words": {
      const lines = violation.found
        .map(({ path, line, words }) => `  ${path}:${line} names ${words.join(", ")}\n`)
        .join("");
      return violation.allowed === 0
        ? `${violation.crate} isn't an app crate in ${POLICY_NAME}, so it names no app concept outside tests; put app rules in a plugin crate (.cursor/rules/engine-in-rust.mdc):\n${lines}`
        : `${violation.crate} names app concepts on ${violation.found.length} lines outside its frozen files, past the ${violation.allowed} in ${RATCHET_NAME}; move app code to a plugin crate instead of adding to it:\n${lines}`;
    }
    case "app-words-lower":
      return `${violation.crate} names app concepts on ${violation.count} lines outside its frozen files: lower its appLines in ${RATCHET_NAME} from ${violation.allowed} to ${violation.count}\n`;
    case "unknown-crate":
      return `${RATCHET_NAME} gives appLines to ${violation.crate}, but crates/ has no such crate\n`;
    case "frozen-missing":
      return `${RATCHET_NAME} freezes ${violation.path}, which no longer exists: remove its entry\n`;
    case "frozen-over":
      return `${violation.path} has ${violation.lines} lines of code outside tests, past the ${violation.budget} ${RATCHET_NAME} freezes it at: the compiler's app code doesn't grow, so remove as many lines as you add or move the code to a plugin crate\n`;
    case "frozen-under":
      return `${violation.path} has ${violation.lines} lines of code outside tests: lower its entry in ${RATCHET_NAME} from ${violation.budget} to ${violation.lines}\n`;
    default: {
      const unhandled: never = violation;
      throw new Error(`unhandled violation ${String(unhandled)}`);
    }
  }
}

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const cratesRoot = join(repoRoot, "crates");
const repoPath = (path: string) => relative(repoRoot, path).split(sep).join("/");
const crates: ScannedCrate[] = (await readCrates(cratesRoot)).map((crate) => {
  const roles = crateRoles(crate, cratesRoot);
  return {
    name: crate.name,
    files: [...crate.files]
      .filter(([path]) => roles.get(path) !== "test")
      .map(([path, source]) => ({ path: repoPath(path), ...nonTestCode(source) })),
  };
});
const violations = appCodeViolations(readPolicy(), readRatchet(), crates);
for (const violation of violations) stderr.write(message(violation));
if (violations.length > 0) process.exitCode = 1;
