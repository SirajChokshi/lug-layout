import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const CHECK_TIMEOUT_MS = 180_000;

it(
  "keeps the committed flexible donor table equal to the donors derived from the pinned models",
  () => {
    const run = spawnSync(process.execPath, [join(here, "flexible-donors.ts"), "--check"], {
      encoding: "utf8",
    });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    expect(run.stdout).toContain("matches");
  },
  CHECK_TIMEOUT_MS,
);
