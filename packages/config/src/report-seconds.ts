import { relative } from "node:path";
import type { UnitSeconds } from "./test-units.ts";

interface ReportTest {
  readonly ancestorTitles: ReadonlyArray<string>;
  readonly title: string;
  readonly status: string;
  readonly duration?: number | null;
}

export interface Report {
  readonly testResults: ReadonlyArray<{
    readonly name: string;
    readonly assertionResults: ReadonlyArray<ReportTest>;
  }>;
}

export interface MeasuredSeconds {
  readonly files: Readonly<Record<string, number>>;
  readonly units: Readonly<Record<string, UnitSeconds>>;
}

const MILLISECONDS_PER_SECOND = 1000;
const TENTHS = 10;
const RAN = new Set(["passed", "failed"]);

function median(values: ReadonlyArray<number>): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function byName<T>(entries: ReadonlyArray<readonly [string, T]>): Record<string, T> {
  return Object.fromEntries(entries.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function unitMilliseconds(report: Report, root: string): Map<string, Map<string, number>> {
  const files = new Map<string, Map<string, number>>();
  for (const { name, assertionResults } of report.testResults) {
    const file = relative(root, name);
    for (const { ancestorTitles, title, status, duration } of assertionResults) {
      if (!RAN.has(status)) continue;
      const units = files.get(file) ?? new Map<string, number>();
      const unit = ancestorTitles[0] ?? title;
      units.set(unit, (units.get(unit) ?? 0) + (duration ?? 0));
      files.set(file, units);
    }
  }
  return files;
}

export function measuredSeconds(
  reports: ReadonlyArray<Report>,
  root: string,
  unitsFromSeconds: number,
): MeasuredSeconds {
  const runs = new Map<string, Map<string, number[]>>();
  for (const report of reports) {
    for (const [file, units] of unitMilliseconds(report, root)) {
      const known = runs.get(file) ?? new Map<string, number[]>();
      for (const [unit, milliseconds] of units) {
        known.set(unit, [...(known.get(unit) ?? []), milliseconds / MILLISECONDS_PER_SECOND]);
      }
      runs.set(file, known);
    }
  }
  const measured = [...runs].map(([file, units]) => {
    const seconds = [...units].map(([unit, each]) => [unit, median(each)] as const);
    return { file, seconds, total: seconds.reduce((sum, [, each]) => sum + each, 0) };
  });
  return {
    files: byName(
      measured.flatMap(({ file, total }) =>
        Math.round(total) > 0 ? [[file, Math.round(total)] as const] : [],
      ),
    ),
    units: byName(
      measured.flatMap(({ file, seconds, total }) =>
        total >= unitsFromSeconds
          ? [
              [
                file,
                byName(
                  seconds.map(
                    ([unit, each]) => [unit, Math.round(each * TENTHS) / TENTHS] as const,
                  ),
                ),
              ] as const,
            ]
          : [],
      ),
    ),
  };
}
