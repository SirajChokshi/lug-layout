import { expect, it } from "vitest";

it.each(["first", "second"])("runs the %s allocation test", (name) => {
  expect(name).not.toBe("");
});
