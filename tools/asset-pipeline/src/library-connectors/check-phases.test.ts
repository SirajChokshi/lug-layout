import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHECK_PHASES, phaseRun, selectedPhases, type CheckPhase } from "./check-phases.ts";

const WORKFLOW = fileURLToPath(new URL("../../../../.github/workflows/ci.yml", import.meta.url));
const JOB_HEADER = "  library-connectors:\n";
const PHASES_COMMAND =
  "run: pnpm --filter @brr/asset-pipeline library-connectors --check --only ${{ matrix.phases }}";
const WHOLE_CHECK_COMMAND = /library-connectors --check\s*$/mu;
const RECORDS_PATH = "path: tools/asset-pipeline/dist/library-connectors";
const SAVES_A_CACHE = "uses: actions/cache/save@";
const RAN_THE_RECORDS_PHASE = "contains(matrix.phases, 'records')";

function workflowJob(): string {
  const job = readFileSync(WORKFLOW, "utf8")
    .split(/\n(?= {2}[a-z0-9-]+:\n)/u)
    .find((block) => block.startsWith(JOB_HEADER));
  if (job === undefined) throw new Error("ci.yml has no library-connectors job");
  return job;
}

function jobSteps(job: string): ReadonlyArray<string> {
  return job.split(/\n(?= {6}- )/u).slice(1);
}

function matrixPhaseLists(job: string): ReadonlyArray<string> {
  return [...job.matchAll(/^ {12}phases: (.+)$/gmu)].map((match) => match[1] ?? "");
}

function partsFlagged(job: string, flag: string): number {
  return job.split("\n").filter((line) => line === `            ${flag}: true`).length;
}

describe("the phases of library-connectors --check", () => {
  it("runs every phase, in order, when no phase is named", () => {
    expect(selectedPhases([])).toEqual(CHECK_PHASES);
    expect(selectedPhases(["--check"])).toEqual(CHECK_PHASES);
    expect(CHECK_PHASES).toEqual(["records", "end-faces", "moves", "seats", "pins"]);
  });

  it("builds what the whole check built and prepares nothing ahead of its records phase", () => {
    expect(phaseRun(selectedPhases(["--check"]))).toEqual({
      phases: ["records", "end-faces", "moves", "seats", "pins"],
      binaries: ["library-connectors", "track-geometry", "library-seats", "library-pins"],
      restoresInputsFirst: false,
      ensuresPinnedRecordsFirst: false,
    });
  });

  it("runs, over the phases named one at a time, each phase of the whole check exactly once", () => {
    const alone = CHECK_PHASES.map((phase) => selectedPhases(["--check", "--only", phase]));
    expect(alone.flat()).toEqual(CHECK_PHASES);
    for (const [at, phases] of alone.entries()) expect(phases).toEqual([CHECK_PHASES[at]]);
  });

  it("runs the named phases in the whole check's order, wherever the flags stand", () => {
    expect(selectedPhases(["--check", "--only", "moves,end-faces"])).toEqual([
      "end-faces",
      "moves",
    ]);
    expect(selectedPhases(["--only", "seats,records", "--check"])).toEqual(["records", "seats"]);
  });

  it("refuses a phase it doesn't know, none, one named twice, two lists, and a run that isn't a check", () => {
    expect(() => selectedPhases(["--check", "--only", "glyphs"])).toThrow(/"glyphs"/u);
    expect(() => selectedPhases(["--check", "--only", "records,glyphs"])).toThrow(/"glyphs"/u);
    expect(() => selectedPhases(["--check", "--only", "Records"])).toThrow(/"Records"/u);
    expect(() => selectedPhases(["--check", "--only", "records,"])).toThrow(/""/u);
    expect(() => selectedPhases(["--check", "--only"])).toThrow(/names no phase/u);
    expect(() => selectedPhases(["--check", "--only", ""])).toThrow(/names no phase/u);
    expect(() => selectedPhases(["--only", "--check"])).toThrow(/names no phase/u);
    expect(() => selectedPhases(["--check", "--only", "moves,moves"])).toThrow(/more than once/u);
    expect(() => selectedPhases(["--check", "--only", "moves", "--only", "seats"])).toThrow(
      /more than once/u,
    );
    expect(() => selectedPhases(["--only", "seats"])).toThrow(/needs --check/u);
  });

  it("restores the inputs for a run without the records phase, which restores them itself", () => {
    const withoutRecords: ReadonlyArray<ReadonlyArray<CheckPhase>> = [
      ["end-faces"],
      ["moves"],
      ["seats"],
      ["end-faces", "moves"],
      ["end-faces", "moves", "seats"],
    ];
    for (const phases of withoutRecords) expect(phaseRun(phases).restoresInputsFirst).toBe(true);
    expect(phaseRun(["records"]).restoresInputsFirst).toBe(false);
    expect(phaseRun(["records", "seats"]).restoresInputsFirst).toBe(false);
  });

  it("makes sure the pinned records are there for a seats or pins run that doesn't compute them", () => {
    expect(phaseRun(["seats"])).toEqual({
      phases: ["seats"],
      binaries: ["library-seats"],
      restoresInputsFirst: true,
      ensuresPinnedRecordsFirst: true,
    });
    expect(phaseRun(["moves", "seats"]).ensuresPinnedRecordsFirst).toBe(true);
    expect(phaseRun(["pins"])).toEqual({
      phases: ["pins"],
      binaries: ["library-pins"],
      restoresInputsFirst: true,
      ensuresPinnedRecordsFirst: true,
    });
    expect(phaseRun(["records", "pins"]).ensuresPinnedRecordsFirst).toBe(false);
    expect(phaseRun(["records", "seats"]).ensuresPinnedRecordsFirst).toBe(false);
    expect(phaseRun(["end-faces", "moves"])).toEqual({
      phases: ["end-faces", "moves"],
      binaries: ["track-geometry"],
      restoresInputsFirst: true,
      ensuresPinnedRecordsFirst: false,
    });
    expect(phaseRun(["records"]).binaries).toEqual(["library-connectors"]);
  });
});

describe("the library-connectors job of ci.yml", () => {
  const job = workflowJob();
  const steps = jobSteps(job);

  it("deals every phase of the whole check to exactly one part", () => {
    const dealt = matrixPhaseLists(job).map((list) => selectedPhases(["--check", "--only", list]));
    expect(dealt.length).toBeGreaterThan(1);
    expect(dealt.flat().toSorted()).toEqual([...CHECK_PHASES].toSorted());
    expect(steps.filter((step) => step.includes(PHASES_COMMAND))).toHaveLength(1);
    expect(steps.filter((step) => WHOLE_CHECK_COMMAND.test(step))).toHaveLength(0);
  });

  it("gives each part a phase list, and the shadow patch check and glyph parity to one part each", () => {
    const parts = /^ {8}part: \[(.+)\]$/mu.exec(job)?.[1]?.split(", ") ?? [];
    expect(matrixPhaseLists(job)).toHaveLength(parts.length);
    for (const part of parts)
      expect(job).toContain(`          - part: ${part}\n            phases: `);
    expect(partsFlagged(job, "shadow-patches")).toBe(1);
    expect(partsFlagged(job, "glyph-parity")).toBe(1);
    expect(steps.filter((step) => step.includes("shadow-patches --check"))).toHaveLength(1);
    expect(steps.filter((step) => step.includes("run: pnpm glyph-parity"))).toHaveLength(1);
  });

  it("saves the records only from the part whose phases computed and checked them", () => {
    const saves = steps.filter(
      (step) => step.includes(SAVES_A_CACHE) && step.includes(RECORDS_PATH),
    );
    expect(saves).toHaveLength(1);
    for (const save of saves) {
      expect(save).toContain(`&& ${RAN_THE_RECORDS_PHASE} &&`);
      expect(save).not.toContain(`!${RAN_THE_RECORDS_PHASE}`);
    }
    const phasesAt = steps.findIndex((step) => step.includes(PHASES_COMMAND));
    const saveAt = steps.findIndex((step) => saves.includes(step));
    expect(saveAt).toBeGreaterThan(phasesAt);
  });
});
