import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripOnlyEntries, stripOnlyReport } from "./check.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const libraryRoot = join(repoRoot, "packages") + sep;

const report = await stripOnlyReport(repoRoot, stripOnlyEntries(repoRoot), (file) =>
  file.startsWith(libraryRoot),
);
const libraries = report.files.filter((file) => join(repoRoot, file).startsWith(libraryRoot));
process.stdout.write(
  `strip-only: ${report.entries.length} entry points run with plain node reach ${report.files.length} modules, ${libraries.length} of them in packages/\n`,
);
for (const { file, message } of report.issues) {
  process.stderr.write(`${relative(repoRoot, join(repoRoot, file))}: ${message}\n`);
}
if (report.issues.length > 0) {
  process.stderr.write(
    `strip-only: ${report.issues.length} module(s) that plain node can't load; keep TypeScript-only syntax (parameter properties, enums, namespaces, decorators) out of them\n`,
  );
  process.exitCode = 1;
}
