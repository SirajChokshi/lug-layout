import { defineConfig } from "@playwright/test";

const PORT = 4173;
const PREVIEW_URL = `http://127.0.0.1:${PORT}/`;
const chromePath = process.env["CHROME"];
const appDir = process.env["E2E_APP_DIR"];
const appUrl = process.env["E2E_APP_URL"];
const SWIFTSHADER_PIXEL_RATIO = 0.5;
const UTF8_LOCALE = /utf-?8/iu;
const UTF8_LOCALE_NAME = "C.UTF-8";

function chromeReadsEveryFileName(): boolean {
  if (process.platform !== "linux") return true;
  const locale = process.env["LC_ALL"] || process.env["LC_CTYPE"] || process.env["LANG"] || "";
  return UTF8_LOCALE.test(locale);
}

function environmentWithUtf8Locale(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[name] = value;
  }
  environment["LC_ALL"] = UTF8_LOCALE_NAME;
  return environment;
}

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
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
    baseURL: appUrl ?? PREVIEW_URL,
    viewport: { width: 1600, height: 900 },
    deviceScaleFactor: SWIFTSHADER_PIXEL_RATIO,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      ...(chromePath ? { executablePath: chromePath } : { channel: "chrome" }),
      args: ["--ignore-gpu-blocklist", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      ...(chromeReadsEveryFileName() ? {} : { env: environmentWithUtf8Locale() }),
    },
  },
  ...(appUrl === undefined
    ? {
        webServer: {
          command: `pnpm --filter @brr/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort${appDir ? ` --outDir ${appDir}` : ""}`,
          url: PREVIEW_URL,
          reuseExistingServer: false,
          timeout: 60_000,
        },
      }
    : {}),
});
