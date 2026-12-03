import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { noMils } from "./no-mils.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const flagged = (count: number) =>
  Array.from({ length: count }, () => ({ messageId: "geometryOnly" }));

new RuleTester().run("no-mils", noMils, {
  valid: [
    { code: "export const families = new Map<string, number>();", filename: "a.ts" },
    { code: 'export const team = "Tamils";', filename: "a.ts" },
    { code: "export const millis = Date.now();", filename: "a.ts" },
    { code: 'export const join = "module join";', filename: "a.ts" },
    { code: "export const similar = smile + emile;", filename: "a.ts" },
    { code: "export const plural = /families|similar|millis/u;", filename: "a.ts" },
  ],
  invalid: [
    {
      code: 'export function restOf(kind: string): number { return kind === "mils-module" ? milsRest : 0; }',
      filename: "a.ts",
      errors: flagged(2),
    },
    { code: "export const MILS_PROFILE = 640;", filename: "a.ts", errors: flagged(1) },
    {
      code: 'import { milsEdge } from "./mils-edge.ts";\nexport const edge = milsEdge;',
      filename: "a.ts",
      errors: flagged(4),
    },
    { code: "export const yes = profile.isMILSModule;", filename: "a.ts", errors: flagged(1) },
    { code: "export const name = `${set}-mils-${side}`;", filename: "a.ts", errors: flagged(1) },
    {
      code: "export const isModule = (name: string): boolean => /mils/i.test(name);",
      filename: "a.ts",
      errors: flagged(1),
    },
    { code: "export const MODULE = /\\bMILS\\b/;", filename: "a.ts", errors: flagged(1) },
    {
      code: "export class Module { #milsWidth = 32; get width(): number { return this.#milsWidth; } }",
      filename: "a.ts",
      errors: flagged(2),
    },
  ],
});
