const LOG_LINE_START = /^\d{4}-\d\d-\d\dT[\d:.]+Z /u;
const ESCAPE = String.fromCodePoint(27);
const COLOURS = new RegExp(`${ESCAPE}\\[[\\d;]*m`, "gu");
const PLAYWRIGHT_FAILURE = /^\s*\d+\) (\[[^\]]+\] › .+?)\s*─*$/u;
const VITEST_FAILURE = /^\s*FAIL\s+(\S.*)$/u;
const RETRY_NOTE = /\s+\(retry #\d+\)$/u;
const MOST_TESTS_NAMED = 20;

export function failingTests(log: string): ReadonlyArray<string> {
  const named = log.split("\n").flatMap((raw) => {
    const line = raw.replace(LOG_LINE_START, "").replaceAll(COLOURS, "").trimEnd();
    const found = PLAYWRIGHT_FAILURE.exec(line)?.[1] ?? VITEST_FAILURE.exec(line)?.[1];
    return found === undefined ? [] : [found.replace(RETRY_NOTE, "")];
  });
  return [...new Set(named)].slice(0, MOST_TESTS_NAMED);
}
