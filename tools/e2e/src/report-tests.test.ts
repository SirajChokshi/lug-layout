import { describe, expect, it } from "vitest";
import { reportTests, type Report } from "./report-tests.ts";

function spec(title: string, ...durations: ReadonlyArray<number>) {
  return { title, tests: [{ results: durations.map((duration) => ({ duration })) }] };
}

describe("tests named from a Playwright report", () => {
  it("names each test by its file, describe titles and title, as --test-list reads them, with its results' time", () => {
    const report: Report = {
      suites: [
        {
          title: "a.spec.ts",
          specs: [spec("top-level test", 1200)],
          suites: [
            {
              title: "1024×768, fine pointer",
              specs: [spec("in a describe", 300, 400)],
              suites: [{ title: "", specs: [spec("in an untitled describe")] }],
            },
          ],
        },
        { title: "b.spec.ts", specs: [spec("top-level test", 50)] },
      ],
    };

    expect(reportTests(report)).toEqual([
      { id: "a.spec.ts › top-level test", milliseconds: 1200 },
      { id: "a.spec.ts › 1024×768, fine pointer › in a describe", milliseconds: 700 },
      { id: "a.spec.ts › 1024×768, fine pointer › in an untitled describe", milliseconds: 0 },
      { id: "b.spec.ts › top-level test", milliseconds: 50 },
    ]);
  });

  it.each([
    "Build › Plan",
    "a trailing space ",
    " a leading space",
    "a line\nbreak",
    "a carriage\rreturn",
  ])("refuses a title --test-list would split or trim: %j", (title) => {
    const report: Report = {
      suites: [{ title: "a.spec.ts", suites: [{ title, specs: [spec("x")] }] }],
    };

    expect(() => reportTests(report)).toThrow(`can't name "a.spec.ts › `);
  });

  it("refuses a test whose titles another test's start with, which --test-list would run with it", () => {
    const report: Report = {
      suites: [
        {
          title: "a.spec.ts",
          specs: [spec("hover")],
          suites: [{ title: "hover", specs: [spec("in Play")] }],
        },
      ],
    };

    expect(() => reportTests(report)).toThrow(
      "can't name a.spec.ts › hover without also running a.spec.ts › hover › in Play",
    );
  });
});
