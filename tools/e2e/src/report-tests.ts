interface ReportResult {
  readonly duration: number;
  readonly status?: string;
}

interface ReportSpec {
  readonly title: string;
  readonly tests: ReadonlyArray<{ readonly results: ReadonlyArray<ReportResult> }>;
}

interface ReportSuite {
  readonly title: string;
  readonly specs?: ReadonlyArray<ReportSpec>;
  readonly suites?: ReadonlyArray<ReportSuite>;
}

export interface Report {
  readonly suites: ReadonlyArray<ReportSuite>;
}

export interface ReportTest {
  readonly id: string;
  readonly milliseconds: number;
}

const SEPARATOR = " › ";
const UNNAMEABLE_IN_A_TEST_LIST = /[›\r\n]/u;
const FILE_AND_TITLE = 2;

function nameable(title: string, path: ReadonlyArray<string>): string {
  if (UNNAMEABLE_IN_A_TEST_LIST.test(title) || title !== title.trim()) {
    throw new Error(
      `Playwright's --test-list can't name ${JSON.stringify([...path, title].join(SEPARATOR))}, whose title holds "›" or a line break, or starts or ends with a space`,
    );
  }
  return title;
}

function refusePrefixes(tests: ReadonlyArray<ReportTest>): void {
  const ids = new Set(tests.map(({ id }) => id));
  for (const { id } of tests) {
    const titles = id.split(SEPARATOR);
    for (let length = FILE_AND_TITLE; length < titles.length; length += 1) {
      const prefix = titles.slice(0, length).join(SEPARATOR);
      if (ids.has(prefix)) {
        throw new Error(
          `Playwright's --test-list can't name ${prefix} without also running ${id}, whose titles start with it`,
        );
      }
    }
  }
}

export function reportTests(report: Report, passedOnly = false): ReadonlyArray<ReportTest> {
  const tests: ReportTest[] = [];
  const walk = (suite: ReportSuite, path: ReadonlyArray<string>): void => {
    const here = suite.title === "" ? path : [...path, nameable(suite.title, path)];
    for (const spec of suite.specs ?? []) {
      const attempts = spec.tests.flatMap((test) => test.results);
      if (
        passedOnly &&
        (attempts.length === 0 || attempts.some((result) => result.status !== "passed"))
      ) {
        continue;
      }
      tests.push({
        id: [...here, nameable(spec.title, here)].join(SEPARATOR),
        milliseconds: spec.tests
          .flatMap(({ results }) => results.map(({ duration }) => duration))
          .reduce((sum, duration) => sum + duration, 0),
      });
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of report.suites) walk(suite, []);
  refusePrefixes(tests);
  return tests;
}
