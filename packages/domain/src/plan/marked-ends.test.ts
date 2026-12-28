import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { describe, expect, it } from "vitest";
import { withEndMarked } from "./marked-ends.ts";
import { PlanDelta } from "./plan-delta.ts";
import { PlanEvaluation } from "./plan-evaluation.ts";
import type { MarkedEnd, PlanRegion } from "./plan-region.ts";
import { LABEL_NUMBERED } from "./plan-rows.ts";
import { TRACK_OPEN_END, TRACK_SIDING_END } from "./track-issue-rows.ts";

const layoutKernel = freshLayoutKernel();
const ON_KERNEL = { kernel: layoutKernel };

const MODULE_END = { x: 1280, z: 960.2843137254902 };
const SIDING_END = { x: 640, z: 1503.4314575050762 };
const LOOSE_END = { x: 1900, z: 400 };
const ONE_STUD = 20;

function plan(markedEnds: ReadonlyArray<MarkedEnd> = []): PlanRegion {
  return {
    id: "plan",
    name: "Yard",
    originChunkX: 0,
    originChunkZ: 0,
    footprint: {
      roomWidthMm: 1000,
      roomDepthMm: 1000,
      rooms: [],
      tables: [
        {
          id: "t",
          number: 1,
          name: "Table 1",
          rect: { x: 0, z: 0, width: 1000, depth: 1000 },
          heightMm: 750,
        },
      ],
      obstacles: [],
      aisles: [],
      ...(markedEnds.length === 0 ? {} : { markedEnds }),
    },
    maxOverhangMm: 0,
    maxReachMm: 100_000,
  };
}

interface End {
  readonly kind: number;
  readonly x: number;
  readonly z: number;
}

function trackEnds(ends: ReadonlyArray<End>): PlanDelta {
  const delta = new PlanDelta();
  const rows = delta.writeTrackIssues();
  const box = Float64Array.of(0, 0, 0, 2400, 10, 2400);
  ends.forEach((end, piece) => {
    const issue = rows.add(end.kind, "", "");
    rows.x[issue] = end.x;
    rows.z[issue] = end.z;
    const owner = rows.addOwner(issue, LABEL_NUMBERED, "Train Track 9V Straight", piece);
    rows.setOwnerBox(owner, box, 0);
    rows.ownerLabelA[owner] = piece + 1;
  });
  return delta;
}

function evaluated(region: PlanRegion, ends: ReadonlyArray<End>): PlanEvaluation {
  const evaluation = new PlanEvaluation(ON_KERNEL);
  evaluation.addRegion(region);
  evaluation.apply(trackEnds(ends));
  return evaluation;
}

function state(evaluation: PlanEvaluation) {
  return {
    issues: evaluation.issues(0).map((issue) => [issue.severity, issue.message]),
    count: evaluation.issueCount(0),
    marked: evaluation.markedEndCounts(0),
  };
}

function outside(evaluation: PlanEvaluation) {
  return evaluation.sandboxIssues().map(({ severity, message }) => [severity, message]);
}

const LAID: ReadonlyArray<End> = [
  { kind: TRACK_OPEN_END, ...MODULE_END },
  { kind: TRACK_SIDING_END, ...SIDING_END },
  { kind: TRACK_OPEN_END, ...LOOSE_END },
];

describe("track ends marked as continuing to the next module or as dead ends by design", () => {
  it("leaves a marked open end and a marked siding end out of the plan's issues and counts each by its mark, while an unmarked end stays an error", () => {
    const marked = withEndMarked(
      withEndMarked(plan(), MODULE_END, "continues"),
      SIDING_END,
      "dead-end",
    );
    expect(state(evaluated(marked, LAID))).toEqual({
      issues: [
        [
          "error",
          "Open end of Train Track 9V Straight #3 on Table 1, 95 studs from the left and 20 studs from the back",
        ],
      ],
      count: 1,
      marked: { continues: 1, deadEnds: 1 },
    });
    expect(state(evaluated(plan(), LAID)).issues).toEqual([
      [
        "error",
        "Open end of Train Track 9V Straight #1 on Table 1, 64 studs from the left and 48 studs from the back",
      ],
      [
        "warning",
        "Dead-end siding of Train Track 9V Straight #2 on Table 1, 32 studs from the left and 75.2 studs from the back",
      ],
      [
        "error",
        "Open end of Train Track 9V Straight #3 on Table 1, 95 studs from the left and 20 studs from the back",
      ],
    ]);
  });

  it("lists an end marked inside a plan as outside no plan, and one the plan leaves behind as outside every plan again", () => {
    const marked = withEndMarked(plan(), MODULE_END, "continues");
    const evaluation = evaluated(marked, LAID.slice(0, 1));
    const inside = outside(evaluation);
    evaluation.removeRegion(0);
    const planGone = outside(evaluation);
    evaluation.addRegion(marked);

    expect({ inside, planGone, planBack: outside(evaluation) }).toEqual({
      inside: [],
      planGone: [
        [
          "warning",
          "Open end of Train Track 9V Straight #1, 64 studs right and 48 studs forward from the layout's starting point",
        ],
      ],
      planBack: [],
    });
  });

  it("reports the end again once the track moves and its end point no longer matches the mark exactly, and drops it from the counts", () => {
    const marked = withEndMarked(plan(), MODULE_END, "continues");
    const evaluation = evaluated(marked, LAID.slice(0, 1));
    const before = { ...state(evaluation), version: evaluation.issueVersion(0) };
    evaluation.apply(
      trackEnds([{ kind: TRACK_OPEN_END, ...MODULE_END, x: MODULE_END.x + ONE_STUD }]),
    );
    expect([before, { ...state(evaluation), version: evaluation.issueVersion(0) }]).toEqual([
      { issues: [], count: 0, marked: { continues: 1, deadEnds: 0 }, version: before.version },
      {
        issues: [
          [
            "error",
            "Open end of Train Track 9V Straight #1 on Table 1, 65 studs from the left and 48 studs from the back",
          ],
        ],
        count: 1,
        marked: { continues: 0, deadEnds: 0 },
        version: before.version + 1,
      },
    ]);
  });

  it("switches an end from one mark to the other, unmarks it, and keeps one mark per end point", () => {
    const continuing = withEndMarked(plan(), MODULE_END, "continues");
    const switched = withEndMarked(continuing, MODULE_END, "dead-end");
    const unmarked = withEndMarked(switched, MODULE_END, null);
    expect([
      continuing.footprint.markedEnds,
      switched.footprint.markedEnds,
      unmarked.footprint.markedEnds,
      withEndMarked(switched, MODULE_END, "dead-end") === switched,
    ]).toEqual([
      [{ ...MODULE_END, kind: "continues" }],
      [{ ...MODULE_END, kind: "dead-end" }],
      undefined,
      true,
    ]);
    expect(state(evaluated(switched, LAID.slice(0, 1))).marked).toEqual({
      continues: 0,
      deadEnds: 1,
    });
  });
});

describe("the end point a track issue row carries", () => {
  it("is the exact end, for open ends and siding ends alike", () => {
    const evaluation = evaluated(plan(), LAID.slice(0, 2));
    expect(evaluation.issues(0).map((issue) => issue.end)).toEqual([MODULE_END, SIDING_END]);
  });
});

it("describes a track end outside every plan by the nearest table", () => {
  const delta = new PlanDelta();
  const rows = delta.writeTrackIssues();
  const issue = rows.add(TRACK_OPEN_END, "", "");
  rows.x[issue] = 300000;
  rows.z[issue] = 400;
  const owner = rows.addOwner(issue, LABEL_NUMBERED, "Train Track 9V Straight", 0);
  rows.setOwnerBox(owner, Float64Array.of(299800, 0, 380, 300000, 10, 420), 0);
  rows.ownerLabelA[owner] = 1;
  const evaluation = new PlanEvaluation(ON_KERNEL);
  evaluation.addRegion(plan());
  evaluation.apply(delta);
  expect(evaluation.sandboxIssues().map(({ message }) => message)).toEqual([
    "Open end of Train Track 9V Straight #1 outside Table 1, 14875 studs past the right edge and 20 studs from the back",
  ]);
});
