import { describe, expect, it } from "vitest";
import { jobsToRunAgain, retryNote } from "./retry.ts";

const JOBS = [{ name: "lint" }, { name: "client 5/12" }, { name: "client 8/12" }];
const MESSAGE = `Test main, #12 together, try 2\n\n${retryNote(["client 8/12", "lint"])}\n`;

describe("a run that repeats the jobs that failed", () => {
  it("runs every job on a landing group's own branch, whatever the commit says", () => {
    expect(jobsToRunAgain("land-group/queue", MESSAGE, JOBS)).toEqual(JOBS);
  });

  it("runs only the jobs its commit names on a retry branch", () => {
    expect(jobsToRunAgain("land-retry/queue", MESSAGE, JOBS)).toEqual([
      { name: "lint" },
      { name: "client 8/12" },
    ]);
  });

  it("refuses a retry that names no jobs, which would pass having run nothing", () => {
    expect(() => jobsToRunAgain("land-retry/queue", "Test main, #12 together", JOBS)).toThrow(
      /names the jobs to run again/,
    );
  });

  it("refuses a retry that names a job the change doesn't have, which would pass without it", () => {
    const message = retryNote(["client 8/12", "browser 1/4"]);
    expect(() => jobsToRunAgain("land-retry/queue", message, JOBS)).toThrow(
      /no job named browser 1\/4/,
    );
  });
});
