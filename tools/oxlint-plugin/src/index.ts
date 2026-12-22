import { definePlugin } from "@oxlint/plugins";
import { engineInRust } from "./engine-in-rust.ts";
import { layoutKernelOffMainThread } from "./layout-kernel-off-main-thread.ts";
import { noComments } from "./no-comments.ts";
import { noInterfaceMerge } from "./no-interface-merge.ts";
import { noMathHypot } from "./no-math-hypot.ts";
import { noMils } from "./no-mils.ts";
import { noPartNumbers } from "./no-part-numbers.ts";

export const plugin = definePlugin({
  meta: { name: "brr" },
  rules: {
    "engine-in-rust": engineInRust,
    "layout-kernel-off-main-thread": layoutKernelOffMainThread,
    "no-comments": noComments,
    "no-interface-merge": noInterfaceMerge,
    "no-math-hypot": noMathHypot,
    "no-mils": noMils,
    "no-part-numbers": noPartNumbers,
  },
});

export default plugin;
