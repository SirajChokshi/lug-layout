import { expect, it } from "vitest";
import { changeBetween } from "./git.ts";

const HERE = "HEAD";

it("gives a landing group's run every check main's push run has, though no file changed", () => {
  expect(changeBetween(HERE, HERE, true).scope).toEqual({
    verify: true,
    code: true,
    rust: true,
    pipeline: true,
    e2e: true,
    libraryConnectors: true,
    libraryBake: true,
  });
});

it("gives any other run only the checks its files need", () => {
  const { scope, whole } = changeBetween(HERE, HERE);
  expect(whole).toBe(false);
  expect(Object.values(scope)).toContain(false);
});
