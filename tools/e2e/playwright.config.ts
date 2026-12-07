import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { specShardFrom, specsInShard, type SpecSeconds } from "./src/spec-shards.ts";

const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}/`;
const chromePath = process.env["CHROME"];
const SWIFTSHADER_PIXEL_RATIO = 0.5;
const TEST_DIR = "tests";
const SPEC_SUFFIX = ".spec.ts";
const SPEC_SECONDS: SpecSeconds = JSON.parse(
  readFileSync(new URL("./spec-seconds.json", import.meta.url), "utf8"),
);
const shard = specShardFrom(process.env["E2E_SHARD"]);
const specs = readdirSync(fileURLToPath(new URL(`./${TEST_DIR}/`, import.meta.url)))
  .filter((file) => file.endsWith(SPEC_SUFFIX))
  .toSorted();

export default defineConfig({
  testDir: TEST_DIR,
  testMatch: shard === null ? `*${SPEC_SUFFIX}` : [...specsInShard(specs, SPEC_SECONDS, shard)],
  timeout: 600_000,
  expect: { timeout: 30_000 },
  fullyParallel: true,
  ...(process.env["CI"] ? { workers: 2 } : {}),
  retries: 0,
  forbidOnly: Boolean(process.env["CI"]),
  reporter: process.env["CI"]
    ? [["list"], ["html", { open: "never" }], ["json", { outputFile: "test-results/report.json" }]]
    : "list",
  outputDir: "test-results",
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1600, height: 900 },
    deviceScaleFactor: SWIFTSHADER_PIXEL_RATIO,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      ...(chromePath ? { executablePath: chromePath } : { channel: "chrome" }),
      args: ["--ignore-gpu-blocklist", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  webServer: {
    command: `pnpm --filter @brr/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
