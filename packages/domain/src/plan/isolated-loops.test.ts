import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { describe, expect, it } from "vitest";
import { withLoopIsolated } from "./isolated-loops.ts";
import { PlanDelta } from "./plan-delta.ts";
import { PlanEvaluation } from "./plan-evaluation.ts";
import type { PieceBox, PlanRegion } from "./plan-region.ts";
import { LABEL_AT, LABEL_NUMBERED } from "./plan-rows.ts";
import { TRACK_OPEN_END, TRACK_REVERSING } from "./track-issue-rows.ts";

const layoutKernel = freshLayoutKernel();
const ON_KERNEL = { kernel: layoutKernel };

const BALLOON: PieceBox = [-1240.0482535107421, 0, 640, -439.9517464892578, 56, 1440];
const SWITCH: PieceBox = [-440, 0, 960, -120, 56, 1120];
const ONE_STUD = 20;

function plan(): PlanRegion {
  return {
    id: "plan",
    name: "Yard",
    originChunkX: -4,
    originChunkZ: 0,
    footprint: {
      roomWidthMm: 2000,
      roomDepthMm: 1000,
      rooms: [],
      tables: [
        {
          id: "t",
          number: 1,
          name: "Table 1",
          rect: { x: 0, z: 0, width: 2000, depth: 1000 },
          heightMm: 750,
        },
      ],
      obstacles: [],
      aisles: [],
    },
    maxOverhangMm: 0,
    maxReachMm: 100_000,
  };
}

interface Row {
  readonly kind: number;
  readonly owners: ReadonlyArray<PieceBox>;
}

function trackRows(rows: ReadonlyArray<Row>): PlanDelta {
  const delta = new PlanDelta();
  const written = delta.writeTrackIssues();
  rows.forEach((row) => {
    const issue = written.add(row.kind, "", "");
    written.x[issue] = -440;
    written.z[issue] = 1040;
    row.owners.forEach((box, k) => {
      const owner = written.addOwner(
        issue,
        k === 0 ? LABEL_AT : LABEL_NUMBERED,
        "my-balloon.ldr",
        k,
      );
      written.setOwnerBox(owner, Float64Array.from(box), 0);
      written.ownerLabelA[owner] = k === 0 ? -48 : k;
      written.ownerLabelB[owner] = 0;
    });
  });
  return delta;
}

function evaluated(region: PlanRegion, rows: ReadonlyArray<Row>): PlanEvaluation {
  const evaluation = new PlanEvaluation(ON_KERNEL);
  evaluation.addRegion(region);
  evaluation.apply(trackRows(rows));
  return evaluation;
}

function reversing(evaluation: PlanEvaluation) {
  return evaluation
    .issues(0)
    .filter((issue) => issue.rule === "trackReversing")
    .map((issue) => [issue.severity, issue.loop?.isolated]);
}

const LOOP: Row = { kind: TRACK_REVERSING, owners: [SWITCH, BALLOON] };

describe("reversing loops marked as isolated (an insulated section or an auto-reverser)", () => {
  it("lists a marked loop as a warning that names it isolated, and an unmarked one as an error", () => {
    const marked = withLoopIsolated(plan(), [BALLOON, SWITCH], true);
    const isolated = evaluated(marked, [LOOP]);
    expect({
      marked: reversing(isolated),
      matches: isolated.isolatedLoopMatches(0, 0),
      unmarked: reversing(evaluated(plan(), [LOOP])),
      stored: marked.footprint.isolatedLoops,
    }).toEqual({
      marked: [["warning", true]],
      matches: true,
      unmarked: [["error", false]],
      stored: [{ pieces: [BALLOON, SWITCH] }],
    });
  });

  it("keeps the mark while unrelated track changes, and drops it once a piece of the loop moves, so the loop is an error again", () => {
    const marked = withLoopIsolated(plan(), [SWITCH, BALLOON], true);
    const evaluation = evaluated(marked, [LOOP]);
    evaluation.apply(trackRows([LOOP, { kind: TRACK_OPEN_END, owners: [SWITCH] }]));
    const beside = { loop: reversing(evaluation), matches: evaluation.isolatedLoopMatches(0, 0) };
    const version = evaluation.issueVersion(0);
    const moved: PieceBox = [
      SWITCH[0] + ONE_STUD,
      SWITCH[1],
      SWITCH[2],
      SWITCH[3] + ONE_STUD,
      SWITCH[4],
      SWITCH[5],
    ];
    evaluation.apply(trackRows([{ kind: TRACK_REVERSING, owners: [moved, BALLOON] }]));
    expect({
      beside,
      changed: {
        loop: reversing(evaluation),
        matches: evaluation.isolatedLoopMatches(0, 0),
        bumped: evaluation.issueVersion(0) > version,
      },
    }).toEqual({
      beside: { loop: [["warning", true]], matches: true },
      changed: { loop: [["error", false]], matches: false, bumped: true },
    });
  });

  it("unmarks a loop and keeps one mark per loop", () => {
    const marked = withLoopIsolated(plan(), [SWITCH, BALLOON], true);
    expect([
      withLoopIsolated(marked, [BALLOON, SWITCH], true) === marked,
      withLoopIsolated(marked, [BALLOON, SWITCH], false).footprint.isolatedLoops,
    ]).toEqual([true, undefined]);
  });
});
