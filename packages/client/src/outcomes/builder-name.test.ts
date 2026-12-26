import { expect, it } from "vitest";
import { builderName } from "./builder-name.ts";

const CONFUSABLE_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["My-Wall.ldr", "My-Wall"],
  ["my-wall.ldr", "my-wall"],
  [" my-wall.ldr", "my-wall"],
  ["my-wall.LDR", "my-wall"],
  ["my-wall.mpd", "my-wall"],
  ["MY-WALL.LDR", "MY-WALL"],
];
const MORE_LABELS_THAN_KEPT = 1025;

it("names labels that differ only in case, surrounding space or file extension each by its own builder name, named twice, and again after more than a cache's worth of other labels", () => {
  const named = (): ReadonlyArray<string> =>
    CONFUSABLE_LABELS.flatMap(([label]) => [builderName(label), builderName(label)]);
  const expected = CONFUSABLE_LABELS.flatMap(([, name]) => [name, name]);

  const first = named();
  const others = Array.from({ length: MORE_LABELS_THAN_KEPT }, (_, n) =>
    builderName(`my-other-wall-${n}.ldr`),
  );
  const again = named();

  expect({
    first,
    lastOther: others.at(-1),
    again,
  }).toEqual({
    first: expected,
    lastOther: `my-other-wall-${MORE_LABELS_THAN_KEPT - 1}`,
    again: expected,
  });
});

it("writes every size with × and colours without underscores", () => {
  expect(builderName("3470 Plant Tree Oval 4 x 4 x 6, Dark_Bluish_Grey")).toBe(
    "3470 Plant Tree Oval 4 × 4 × 6, Dark Bluish Grey",
  );
});
