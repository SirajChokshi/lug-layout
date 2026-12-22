import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ldconfigColors } from "./ldconfig-colors.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

it("reads the pinned LDConfig.ldr into exactly the colours the built bundle ships", async () => {
  const ldconfig = await readFile(join(REPO_ROOT, ".cache", "ldraw", "LDConfig.ldr"), "utf8");
  const manifest = JSON.parse(
    await readFile(
      join(REPO_ROOT, "tools", "asset-pipeline", "dist", "bundle", "standard", "manifest.json"),
      "utf8",
    ),
  ) as { readonly colors: unknown };

  expect(ldconfigColors(ldconfig)).toEqual(manifest.colors);
});
