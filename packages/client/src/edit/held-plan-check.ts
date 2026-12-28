import { runJudge } from "./run-frame-judge.ts";
import {
  addRunIssues,
  coverageKernelOf,
  runScene,
  BOX_STRIDE,
  CoverageScratch,
  heldPlanFacts,
  PLAN_TRACK_CROSSES_PLAN_EDGE,
  PLAN_TRACK_CROSSES_SEAM,
  PLAN_TRACK_OFF_TABLES,
  PLAN_TRACK_OUT_OF_REACH,
  PLAN_TRACK_OVER_OBSTACLE,
  PLAN_TRACK_OVERHANGS,
  placementIssues,
  type HeldPlanFacts,
  type PlanIssue,
  type PlanRegionContext,
  type TrackOutline,
} from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { onStudLattice } from "../connect/model-track-ends.ts";
import { writeLocalBox } from "./local-box.ts";
import type { Placeable } from "./placeable.ts";
import {
  localBodyBox,
  NO_INSTANCES,
  planFootprint,
  posedBox,
  writePosedBox,
  type CarriedTrackSource,
  type PlanPose,
} from "./placed-chunks.ts";
import { NO_HELD_PLAN_HINTS, type HeldPlanHint } from "./held-plan-hint.ts";
import { PlanShapes, type LayoutVolumes } from "./plan-shapes.ts";

const HELD_KEY = { chunkKey: -1, slot: -1 } as const;
const HELD_LABEL = "The held item";

export type CarriedPartsSource = (placeable: Placeable) => ReadonlySet<number> | null;

interface HeldPose {
  x: number;
  z: number;
  yPlates: number;
  rot: number;
}

function isOffTable(issue: PlanIssue): boolean {
  return issue.overhangMm > 0 || issue.entirelyOffTables || issue.offTableMm2 > 0;
}

const HINT_ORDER = ["obstacle", "seam", "reach", "planEdge"] as const;

type FlagHint = (typeof HINT_ORDER)[number];

function clearFacts(facts: HeldPlanFacts): void {
  facts.planEdge = false;
  facts.obstacle = false;
  facts.offTables = false;
  facts.overhangShownMm = 0;
  facts.trackOverhang = false;
  facts.seam = false;
  facts.reach = false;
}

interface OverhangSource {
  readonly overhangShownMm: number;
}

const SHOWN_NOW = 0;
const SHOWN_BEFORE = 1;
const SHOWN_NEXT = 2;

class HintTally {
  readonly overhangMm = new Float64Array(1);
  offTables = false;
  trackOverhang = false;
  readonly flags = new Map<FlagHint, boolean>(HINT_ORDER.map((kind) => [kind, false]));

  clear(): void {
    this.overhangMm[0] = 0;
    this.offTables = false;
    this.trackOverhang = false;
    for (let i = 0; i < HINT_ORDER.length; i++) this.flags.set(HINT_ORDER[i] ?? "obstacle", false);
  }

  add(issue: PlanIssue): void {
    switch (issue.rule) {
      case "trackOffTable":
        if (issue.entirelyOffTables) this.offTables = true;
        else this.trackOverhang = true;
        break;
      case "fit":
        if (!isOffTable(issue)) this.flags.set("obstacle", true);
        else if (issue.entirelyOffTables) this.offTables = true;
        else this.tallyOverhang(issue);
        break;
      case "seam":
      case "trackSeam":
        this.flags.set("seam", true);
        break;
      case "reach":
        this.flags.set("reach", true);
        break;
      case "crossesRegion":
        this.flags.set("planEdge", true);
        break;
      default:
        break;
    }
  }

  addFacts(facts: HeldPlanFacts): void {
    if (facts.obstacle) this.flags.set("obstacle", true);
    if (facts.offTables) this.offTables = true;
    this.tallyOverhang(facts);
    if (facts.trackOverhang) this.trackOverhang = true;
    if (facts.seam) this.flags.set("seam", true);
    if (facts.reach) this.flags.set("reach", true);
    if (facts.planEdge) this.flags.set("planEdge", true);
  }

  addLaid(found: number): void {
    if ((found & PLAN_TRACK_OFF_TABLES) !== 0) this.offTables = true;
    else if ((found & PLAN_TRACK_OVERHANGS) !== 0) this.trackOverhang = true;
    if ((found & PLAN_TRACK_OVER_OBSTACLE) !== 0) this.flags.set("obstacle", true);
    if ((found & PLAN_TRACK_CROSSES_SEAM) !== 0) this.flags.set("seam", true);
    if ((found & PLAN_TRACK_OUT_OF_REACH) !== 0) this.flags.set("reach", true);
    if ((found & PLAN_TRACK_CROSSES_PLAN_EDGE) !== 0) this.flags.set("planEdge", true);
  }

  private sizeKind(): HeldPlanHint["kind"] | null {
    if (this.offTables) return "offTables";
    if ((this.overhangMm[0] ?? 0) > 0) return "overhang";
    return this.trackOverhang ? "trackOverhang" : null;
  }

  private tallyOverhang(source: OverhangSource): void {
    this.overhangMm[0] = Math.max(this.overhangMm[0] ?? 0, source.overhangShownMm);
  }

  matches(hints: ReadonlyArray<HeldPlanHint>, shownMm: Float64Array, slot: number): boolean {
    let index = 0;
    const size = hints[index];
    const sizeKind = this.sizeKind();
    if (sizeKind !== null) {
      if (size === undefined) return false;
      if (size.kind !== sizeKind) return false;
      if (size.kind === "overhang" && shownMm[slot] !== this.overhangMm[0]) return false;
      index++;
    }
    for (let i = 0; i < HINT_ORDER.length; i++) {
      const kind = HINT_ORDER[i];
      if (kind === undefined || this.flags.get(kind) !== true) continue;
      if (hints[index]?.kind !== kind) return false;
      index++;
    }
    return index === hints.length;
  }

  hints(): ReadonlyArray<HeldPlanHint> {
    const hints: HeldPlanHint[] = [];
    if (this.offTables) hints.push({ kind: "offTables" });
    else if ((this.overhangMm[0] ?? 0) === 0 && this.trackOverhang) {
      hints.push({ kind: "trackOverhang" });
    } else if ((this.overhangMm[0] ?? 0) > 0) {
      hints.push({ kind: "overhang", mm: this.overhangMm[0] ?? 0 });
    }
    for (const kind of HINT_ORDER) if (this.flags.get(kind) === true) hints.push({ kind });
    return hints.length === 0 ? NO_HELD_PLAN_HINTS : hints;
  }
}

function askAside(regions: ReadonlyArray<PlanRegionContext>, aside: boolean): void {
  for (let i = 0; i < regions.length; i++) {
    const region = regions[i];
    if (region === undefined) continue;
    const remote = coverageKernelOf(region.coverage).remote;
    if (remote !== undefined) remote.aside = aside;
  }
}

function coverageRevision(regions: ReadonlyArray<PlanRegionContext>): number {
  let revision = 0;
  for (let i = 0; i < regions.length; i++) {
    const region = regions[i];
    if (region === undefined) continue;
    const remote = coverageKernelOf(region.coverage).remote;
    if (remote !== undefined) revision = Math.max(revision, remote.revision);
  }
  return revision;
}

export class HeldPlanCheck {
  private readonly shapes = new PlanShapes();

  useLayoutVolumes(layout: LayoutVolumes): void {
    this.shapes.useLayoutVolumes(layout);
  }
  private readonly issues: PlanIssue[] = [];
  private readonly tally = new HintTally();
  private readonly scratch = new CoverageScratch();
  private readonly facts: HeldPlanFacts = {
    planEdge: false,
    obstacle: false,
    offTables: false,
    overhangShownMm: 0,
    trackOverhang: false,
    seam: false,
    reach: false,
  };
  private readonly box = new Float64Array(BOX_STRIDE);
  private readonly bodyBox = new Float64Array(BOX_STRIDE);
  private readonly localBox = new Float64Array(BOX_STRIDE);
  private readonly pose: HeldPose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private placeable: Placeable | null = null;
  private regions: ReadonlyArray<PlanRegionContext> | null = null;
  private bodyOf: Placeable | null = null;
  private bodyParts: ReadonlySet<number> | null = null;
  private localBody: Float64Array | null = null;
  private bodyRuns = false;
  private readonly trackByTurn: Array<ReadonlyArray<TrackOutline> | undefined> = [];
  private readonly latticePose: HeldPose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private judged = -1;
  private covered = -1;
  private hints: ReadonlyArray<HeldPlanHint> = NO_HELD_PLAN_HINTS;
  private before: ReadonlyArray<HeldPlanHint> = NO_HELD_PLAN_HINTS;
  private readonly shownMm = new Float64Array(3);

  constructor(
    private readonly carriedTrack: CarriedTrackSource,
    private readonly carriedParts: CarriedPartsSource,
    layout: LayoutVolumes | null = null,
  ) {
    if (layout) this.shapes.useLayoutVolumes(layout);
  }

  forget(id: string): void {
    this.shapes.forget(id);
    this.placeable = null;
  }

  hintsFor(
    placeable: Placeable,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    regions: ReadonlyArray<PlanRegionContext>,
  ): ReadonlyArray<HeldPlanHint> {
    const { pose } = this;
    if (
      this.placeable === placeable &&
      this.regions === regions &&
      (this.bodyRuns !== true || this.judged === runJudge.revision()) &&
      this.covered === coverageRevision(regions) &&
      pose.x === x &&
      pose.z === z &&
      pose.yPlates === yPlates &&
      pose.rot === rot
    ) {
      return this.hints;
    }
    this.placeable = placeable;
    this.regions = regions;
    this.judged = runJudge.revision();
    this.covered = coverageRevision(regions);
    pose.x = x;
    pose.z = z;
    pose.yPlates = yPlates;
    pose.rot = rot;
    this.issues.length = 0;
    this.tally.clear();
    askAside(regions, true);
    try {
      this.collect(placeable, regions);
    } catch (error) {
      this.placeable = null;
      throw error;
    } finally {
      askAside(regions, false);
    }
    this.tallyIssues();
    return this.recall();
  }

  hintsForGroup(
    models: ReadonlyArray<{ readonly placeable: Placeable }>,
    poses: ReadonlyArray<PlanPose | undefined>,
    regions: ReadonlyArray<PlanRegionContext>,
    laid = 0,
  ): ReadonlyArray<HeldPlanHint> {
    const { pose } = this;
    this.placeable = null;
    this.regions = null;
    this.issues.length = 0;
    this.tally.clear();
    askAside(regions, true);
    try {
      for (let member = 0; member < models.length; member++) {
        const model = models[member];
        const at = poses[member];
        if (model === undefined || at === undefined) continue;
        pose.x = at.x;
        pose.z = at.z;
        pose.yPlates = at.yPlates;
        pose.rot = at.rot;
        this.collect(model.placeable, regions);
        this.settleMember();
      }
    } finally {
      askAside(regions, false);
    }
    this.tally.addLaid(laid);
    this.tallyIssues();
    return this.recall();
  }

  private recall(): ReadonlyArray<HeldPlanHint> {
    const { tally, shownMm } = this;
    if (tally.matches(this.hints, shownMm, SHOWN_NOW)) return this.hints;
    const fromBefore = tally.matches(this.before, shownMm, SHOWN_BEFORE);
    const recalled = fromBefore ? this.before : tally.hints();
    shownMm[SHOWN_NEXT] = fromBefore ? (shownMm[SHOWN_BEFORE] ?? 0) : (tally.overhangMm[0] ?? 0);
    shownMm[SHOWN_BEFORE] = shownMm[SHOWN_NOW] ?? 0;
    shownMm[SHOWN_NOW] = shownMm[SHOWN_NEXT] ?? 0;
    this.before = this.hints;
    this.hints = recalled;
    return recalled;
  }

  private tallyIssues(): void {
    const { issues, tally } = this;
    for (let i = 0; i < issues.length; i++) {
      const issue = issues[i];
      if (issue !== undefined) tally.add(issue);
    }
  }

  private settleMember(): void {
    this.tallyIssues();
    this.issues.length = 0;
  }

  private collect(placeable: Placeable, regions: ReadonlyArray<PlanRegionContext>): void {
    const { facts, pose } = this;
    clearFacts(facts);
    if (regions.length === 0) return;
    const carried = this.carriedParts(placeable);
    if (placeable !== this.bodyOf || carried !== this.bodyParts) this.takeBody(placeable, carried);
    const { x, z, rot } = pose;
    const parts = carried !== null && onStudLattice(x, z) ? carried : null;
    const yLdu = pose.yPlates * PLATE_LDU;
    writePosedBox(this.localBox, x, z, yLdu, rot, this.box);
    const body = parts !== null && this.localBody !== null ? this.bodyBox : null;
    if (body !== null && this.localBody !== null) {
      writePosedBox(this.localBody, x, z, yLdu, rot, body);
    }
    const shape = this.shapes.of(placeable, rot, parts ?? NO_INSTANCES);
    const track = parts === null ? null : this.trackAtOrigin(placeable, rot);
    const runBound = track !== null && this.bodyRuns;
    for (let i = 0; i < regions.length; i++) {
      const region = regions[i];
      if (region === undefined) continue;
      const decided =
        !runBound && heldPlanFacts(region, this.box, shape, body, track, x, z, this.scratch, facts);
      if (!decided) this.measureExactly(placeable, region);
    }
    this.tally.addFacts(facts);
  }

  private takeBody(placeable: Placeable, parts: ReadonlySet<number> | null): void {
    writeLocalBox(placeable.box, this.localBox);
    this.localBody = parts === null ? null : localBodyBox(placeable.partBoxes, parts);
    this.bodyOf = placeable;
    this.bodyParts = parts;
    this.bodyRuns = false;
    this.trackByTurn.length = 0;
  }

  private trackAtOrigin(placeable: Placeable, rot: number): ReadonlyArray<TrackOutline> {
    const known = this.trackByTurn[rot];
    if (known !== undefined) return known;
    this.latticePose.rot = rot;
    const carried = this.carriedTrack(placeable, this.latticePose);
    const outlines = carried?.outlines ?? [];
    this.bodyRuns = (carried?.runs ?? null) !== null;
    this.trackByTurn[rot] = outlines;
    return outlines;
  }

  private measureExactly(placeable: Placeable, region: PlanRegionContext): void {
    const { pose } = this;
    const { x, z } = pose;
    const box = posedBox(placeable.box, x, z, pose.yPlates * PLATE_LDU, pose.rot);
    const { shape, carried } = planFootprint(placeable, pose, this.carriedTrack, this.shapes);
    const placement = {
      key: HELD_KEY,
      ref: placeable.id,
      label: HELD_LABEL,
      box,
      shape,
      carried,
      anchor: { x, z },
    };
    runScene(region);
    placementIssues(region, placement, this.issues);
    addRunIssues(region, placement, this.issues);
  }
}
