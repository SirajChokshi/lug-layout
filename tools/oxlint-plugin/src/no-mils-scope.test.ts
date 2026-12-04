import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const oxlint = fileURLToPath(new URL("../node_modules/.bin/oxlint", import.meta.url));
const plugin = fileURLToPath(new URL("./index.ts", import.meta.url));
const MILS_BRANCH = [
  "export function restOf(kind: string): number {",
  '  return kind === "mils-module" ? 1 : 0;',
  "}",
  "",
].join("\n");
const SOURCES: Readonly<Record<string, string>> = {
  "packages/client/src/edit/placement.ts": MILS_BRANCH,
  "packages/workers/import-worker/src/host.ts": MILS_BRANCH,
  "packages/client/src/edit/placement.test.ts": MILS_BRANCH,
  "packages/client/src/edit/placement.test-support.ts": MILS_BRANCH,
  "packages/ui/src/panel.ts": 'export const label = "MILS module";\n',
};

interface Diagnostic {
  readonly code: string;
  readonly filename: string;
}

async function lintOutput(root: string): Promise<string> {
  try {
    return (await run(oxlint, ["-c", ".oxlintrc.json", "-f", "json", "."], { cwd: root })).stdout;
  } catch (error) {
    const stdout = (error as { readonly stdout?: unknown }).stdout;
    if (typeof stdout === "string" && stdout !== "") return stdout;
    throw error;
  }
}

it("fails a MILS branch in placement and worker sources under the repo's lint config, and leaves the same branch in a test or test support file and a MILS label in the UI alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "no-mils-"));
  try {
    const { $schema: _schema, ...config } = JSON.parse(
      await readFile(join(repoRoot, ".oxlintrc.json"), "utf8"),
    ) as Record<string, unknown>;
    await writeFile(
      join(root, ".oxlintrc.json"),
      JSON.stringify({ ...config, jsPlugins: [plugin] }),
    );
    for (const [path, text] of Object.entries(SOURCES)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const { diagnostics } = JSON.parse(await lintOutput(root)) as {
      readonly diagnostics: ReadonlyArray<Diagnostic>;
    };

    const flagged = diagnostics
      .filter((diagnostic) => diagnostic.code === "brr(no-mils)")
      .map((diagnostic) => diagnostic.filename);

    expect(new Set(flagged)).toEqual(
      new Set([
        "packages/client/src/edit/placement.ts",
        "packages/workers/import-worker/src/host.ts",
      ]),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
