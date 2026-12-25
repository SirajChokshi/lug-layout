import { expect, it } from "vitest";
import { outdatedOutputs } from "./turbo-cache.ts";

it("drops the outputs of tasks turbo no longer lists, and refuses a dry run that lists none", () => {
  const files = ["1f.tar.zst", "1f-meta.json", "2a.tar.zst", "2a-meta.json"];
  expect(outdatedOutputs(files, JSON.stringify({ tasks: [{ hash: "2a" }] }))).toEqual([
    "1f.tar.zst",
    "1f-meta.json",
  ]);
  expect(() => outdatedOutputs(files, JSON.stringify({ tasks: [] }))).toThrow(/lists no tasks/);
});
