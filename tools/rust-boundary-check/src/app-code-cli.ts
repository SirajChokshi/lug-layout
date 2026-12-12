import { existsSync, readFileSync } from "node:fs";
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
    case "app-lines": {
      const lines = violation.found
        .map(({ path, line, words }) => `  ${path}:${line} names ${words.join(", ")}\n`)
        .join("");
      return violation.allowed === 0
        ? `${violation.crate} isn't an app crate in ${POLICY_NAME}, so it names no app concept outside tests; put app rules in a plugin crate (.cursor/rules/engine-in-rust.mdc):\n${lines}`
        : `${violation.crate} holds ${violation.frozenLines + violation.found.length} lines of app code, past the ${violation.allowed} in ${RATCHET_NAME}: ${violation.frozenLines} code lines in its frozen files and these ${violation.found.length} other lines naming app concepts. Its app code doesn't grow, so remove as many lines as you add or move the code to a plugin crate:\n${lines}`;
    }
    case "app-lines-lower":
      return `${violation.crate} holds ${violation.count} lines of app code: lower its appLines in ${RATCHET_NAME} from ${violation.allowed} to ${violation.count}\n`;
    case "unknown-crate":
      return `${RATCHET_NAME} gives appLines to ${violation.crate}, but crates/ has no such crate\n`;
    case "frozen-missing":
      return `${RATCHET_NAME} freezes ${violation.path}, which no longer exists: remove it from the frozen files\n`;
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
const read = (path: string): string | null => {
  const absolute = join(repoRoot, path);
  return existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
};
const violations = appCodeViolations(readPolicy(), readRatchet(), crates, read);
for (const violation of violations) stderr.write(message(violation));
if (violations.length > 0) process.exitCode = 1;
