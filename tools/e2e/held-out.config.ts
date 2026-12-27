import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { harnessFilesOf, harnessFilesOnDisk, HELD_OUT_PARTS } from "./src/held-out/parts.ts";

const PACKAGE_ROOT = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  test: {
    environment: "node",
    include: [
      ...harnessFilesOf(
        process.env["HELD_OUT_PART"],
        HELD_OUT_PARTS,
        harnessFilesOnDisk(PACKAGE_ROOT),
      ),
    ],
    reporters: ["verbose"],
    execArgv: ["--max-old-space-size=16384"],
  },
});
