import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.record.ts"],
    globalSetup: ["./vitest.global-setup.ts"],
    setupFiles: ["./src/import/outside-part-teardown.test-support.ts"],
  },
});
