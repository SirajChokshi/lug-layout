import { domPreset } from "@brr/config/vitest-preset";

export default {
  ...domPreset,
  test: {
    ...domPreset.test,
    setupFiles: ["./vitest.setup.ts"],
  },
};
