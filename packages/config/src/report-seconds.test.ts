import { expect, it } from "vitest";
import { measuredSeconds, type Report } from "./report-seconds.ts";

const ROOT = "/repo/packages/client";

function test(
  title: string,
  milliseconds: number,
  status = "passed",
  ancestorTitles: ReadonlyArray<string> = [],
) {
  return { ancestorTitles, title, status, duration: milliseconds };
}

it("sums a file's tests into whole seconds and, for a file slow enough to split, each top-level test or block into tenths, leaving out what a part skipped", () => {
  const report: Report = {
    testResults: [
      {
        name: `${ROOT}/src/slow.test.ts`,
        assertionResults: [
          test("lays a loop", 2140),
          test("opens", 300, "passed", ["a yard", "with a ladder"]),
          test("closes", 460, "failed", ["a yard"]),
          test("runs in another part", 4, "skipped"),
        ],
      },
      {
        name: `${ROOT}/src/slow.test.ts`,
        assertionResults: [test("lays a loop", 3, "skipped"), test("runs in another part", 1260)],
      },
      { name: `${ROOT}/src/quick.test.ts`, assertionResults: [test("adds", 620)] },
      { name: `${ROOT}/src/instant.test.ts`, assertionResults: [test("is", 3)] },
    ],
  };

  expect(measuredSeconds([report], ROOT, 4)).toEqual({
    files: { "src/quick.test.ts": 1, "src/slow.test.ts": 4 },
    units: {
      "src/slow.test.ts": { "a yard": 0.8, "lays a loop": 2.1, "runs in another part": 1.3 },
    },
  });
});

it("takes each test's median over the runs it ran in", () => {
  const run = (milliseconds: number): Report => ({
    testResults: [
      { name: `${ROOT}/src/slow.test.ts`, assertionResults: [test("lays a loop", milliseconds)] },
    ],
  });
  const without: Report = {
    testResults: [
      { name: `${ROOT}/src/slow.test.ts`, assertionResults: [test("lays a loop", 2, "skipped")] },
    ],
  };

  expect(measuredSeconds([run(9000), without, run(2000), run(3000)], ROOT, 1)).toEqual({
    files: { "src/slow.test.ts": 3 },
    units: { "src/slow.test.ts": { "lays a loop": 3 } },
  });
});
