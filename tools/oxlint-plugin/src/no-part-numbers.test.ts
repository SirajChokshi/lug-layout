import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { noPartNumbers } from "./no-part-numbers.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const valid = (code: string) => ({ code, filename: "a.ts" });
const flagged = (code: string) => ({
  code,
  filename: "a.ts",
  errors: [{ messageId: "geometryOnly" }],
});

new RuleTester().run("no-part-numbers", noPartNumbers, {
  valid: [
    valid(`export const long = "1${"a1".repeat(40)}!";`),
    valid('export const width = "200px";'),
    valid('export const delay = "1200ms";'),
    valid('export const stud = "stud.dat";'),
    valid("export const id = (part: string) => `ldraw:${part}`;"),
    valid('export const prefix = "ldraw:";'),
    valid('export const count = "100";'),
    valid('export const day = "2026-12-08";'),
    valid("export const plates = 3811;"),
  ],
  invalid: [
    flagged('export const head = "3626bpr0001.dat";'),
    flagged('export const headId = "3626bpr0001";'),
    flagged('export const torso = "973pb001";'),
    flagged('export const unofficial = "ldraw:u9017";'),
    flagged('export const unofficialFile = "u9017.dat";'),
    flagged('export const formed = "103671-f1.dat";'),
    flagged('export const baseplate = "3811";'),
    flagged('export const isBaseplate = (id: string) => id === "ldraw:3811";'),
    flagged('export const tile = "3070b.dat";'),
    flagged('export const road = "44336p01";'),
    flagged('export const crossing = "7936-1";'),
    flagged(
      "export const line = (colour: number) => `1 ${colour} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat`;",
    ),
  ],
});
