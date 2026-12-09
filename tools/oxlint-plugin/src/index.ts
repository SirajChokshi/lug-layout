import { definePlugin } from "@oxlint/plugins";
import { noComments } from "./no-comments.ts";
import { noInterfaceMerge } from "./no-interface-merge.ts";
import { noMathHypot } from "./no-math-hypot.ts";
import { noMils } from "./no-mils.ts";

export const plugin = definePlugin({
  meta: { name: "brr" },
  rules: {
    "no-comments": noComments,
    "no-interface-merge": noInterfaceMerge,
    "no-math-hypot": noMathHypot,
    "no-mils": noMils,
  },
});

export default plugin;
