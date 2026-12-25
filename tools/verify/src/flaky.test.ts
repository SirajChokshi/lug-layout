import { describe, expect, it } from "vitest";
import { failingTests } from "./flaky.ts";

const STAMP = "2026-12-25T04:31:07.1234567Z ";

function log(lines: ReadonlyArray<string>): string {
  return lines.map((line) => `${STAMP}${line}`).join("\n");
}

describe("the tests a failed job's log names", () => {
  it("reads Playwright's numbered failures once each, whatever the retry", () => {
    const failed = failingTests(
      log([
        "Running 40 tests using 3 workers",
        "  1) [chromium] › tests/undo.spec.ts:12:3 › undo restores a moved model ───────────────",
        "    Error: expect(received).toBe(expected)",
        "  1) [chromium] › tests/undo.spec.ts:12:3 › undo restores a moved model (retry #1) ────",
        "  2) [chromium] › tests/hotbar.spec.ts:40:5 › hotbar › keeps its slots ─────",
        "  2 failed",
        "    [chromium] › tests/undo.spec.ts:12:3 › undo restores a moved model",
      ]),
    );
    expect(failed).toEqual([
      "[chromium] › tests/undo.spec.ts:12:3 › undo restores a moved model",
      "[chromium] › tests/hotbar.spec.ts:40:5 › hotbar › keeps its slots",
    ]);
  });

  it("reads vitest's failed tests through colour codes", () => {
    const failed = failingTests(
      log([
        " \u001b[32m✓\u001b[39m src/edit/editor.test.ts (812 tests) 40112ms",
        " \u001b[31m×\u001b[39m places a model on a baseplate 5012ms",
        "\u001b[41m FAIL \u001b[49m src/edit/editor.test.ts > the editor > places a model on a baseplate",
        "AssertionError: expected 1 to be 2",
      ]),
    );
    expect(failed).toEqual([
      "src/edit/editor.test.ts > the editor > places a model on a baseplate",
    ]);
  });

  it("names nothing in a log with no failure lines, or no log at all", () => {
    expect(
      failingTests(log(["error: process exited with code 1", "##[error]Process failed"])),
    ).toEqual([]);
    expect(failingTests("")).toEqual([]);
  });

  it("names at most twenty tests", () => {
    const many = Array.from({ length: 50 }, (_, at) => ` FAIL  src/a.test.ts > case ${at}`);
    expect(failingTests(log(many))).toHaveLength(20);
  });
});
