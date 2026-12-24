import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type PartBundle,
} from "@brr/catalog";
import {
  emptyFacts,
  layMoves,
  NO_MEETINGS,
  PlanDelta,
  runMoves,
  solveClosure,
  type PlanIssue,
  type TrackChange,
} from "@brr/domain";
import {
  CHUNK_LDU,
  STUD_LDU,
  attachPose16,
  chunkKey,
  chunkOf,
  composePose16,
  mmFromLdu,
  pose16,
  zeta16,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import { INSTANCE_MATRIX_FLOATS, SCENE_BACKEND, type WorldBox } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { preloadedLayoutEngine } from "../layout/layout-engine.test-support.ts";
import {
  heldPieces,
  latticeFrame,
  modelTrackEnds,
  type FramedTrackPiece,
  type TrackInstances,
} from "../connect/model-track-ends.ts";
import {
  catalogPieceOf,
  chainedPoses,
  instancesAt,
} from "../connect/track-instances.test-support.ts";
import { writeFullRebuild, writeTrackChange, type PlanModelSource } from "../plan/plan-producer.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { TrackDrawing, type TrackCarrier } from "./track-drawing.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

const useTestEngine = await preloadedLayoutEngine();

const kernel = await layoutKernelForTests();
const onKernel = () => kernel;

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const STRAIGHT = "ldraw:74746";
const CURVE = "ldraw:74747";
const RIGHT_SWITCH = "ldraw:75541-f1";
const PLASTIC_STRAIGHT = "ldraw:53401";
const PLASTIC_CURVE = "ldraw:53400";
const TWELVE_VOLT_STRAIGHT = "ldraw:3240bc01";
const TWELVE_VOLT_CURVE = "ldraw:3241ac01";
const FOUR_AND_A_HALF_VOLT_STRAIGHT = "ldraw:3228bc01";
const WIDE_CURVE = "fxbricks:FxTrackR56";
const HALF_TURN_CURVES = 8;
const ORIGIN_CHUNK = -2;
const MODEL_AT = { x: 0, z: 1280 } as const;
const MODEL_LABEL_AT = "at stud 0, 64";
const FAR_EAST_STUDS = 600n;
const ROOM_DEPTH_MM = 3000;
const OFF_FIELD_RADIANS = (0.1 * Math.PI) / 180;
const UNCHECKED_ENDS = "off exact track poses";

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

let bundle: PartBundle;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
});

function studPose(x: bigint, z: bigint, heading: number): Pose16 {
  return pose16(zeta16([x, 0n, 0n, 0n, z, 0n, 0n, 0n]), heading);
}

function catalogIndex(partId: string): number {
  return bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
}

interface Room {
  readonly plans: IPlanService;
  readonly backend: RecordingBackend;
  readonly planId: string;
  readonly tableId: string;
  readonly drawing: TrackDrawing;
  readonly delta: PlanDelta;
}

function room(widthMm = 4000): Room {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  useTestEngine(container);
  const backend = new RecordingBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: widthMm,
    roomDepthMm: ROOM_DEPTH_MM,
    originChunkX: ORIGIN_CHUNK,
    originChunkZ: ORIGIN_CHUNK,
  });
  plans.updatePlan(planId, { maxReachMm: ROOM_DEPTH_MM });
  const tableId = plans.addTable(planId, {
    name: "Table",
    rect: { x: 0, z: 0, width: widthMm, depth: ROOM_DEPTH_MM },
    heightMm: 750,
  });
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), onKernel);
  return { plans, backend, planId, tableId, drawing, delta: new PlanDelta() };
}

function boundsOf(instances: TrackInstances): WorldBox {
  const box = { minX: Infinity, minY: Infinity, minZ: Infinity };
  const top = { maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  const m = instances.matrices;
  for (let i = 0; i < instances.count; i++) {
    const part = bundle.parts[instances.partIndex[i] ?? -1];
    if (!part) throw new Error(`instance ${i} has no part`);
    const o = i * INSTANCE_MATRIX_FLOATS;
    for (const x of [part.boundsMin[0], part.boundsMax[0]]) {
      for (const y of [part.boundsMin[1], part.boundsMax[1]]) {
        for (const z of [part.boundsMin[2], part.boundsMax[2]]) {
          const at = [0, 4, 8].map(
            (r) =>
              (m[o + r] ?? 0) * x +
              (m[o + r + 1] ?? 0) * y +
              (m[o + r + 2] ?? 0) * z +
              (m[o + r + 3] ?? 0),
          );
          box.minX = Math.min(box.minX, (at[0] ?? 0) + MODEL_AT.x);
          box.minY = Math.min(box.minY, at[1] ?? 0);
          box.minZ = Math.min(box.minZ, (at[2] ?? 0) + MODEL_AT.z);
          top.maxX = Math.max(top.maxX, (at[0] ?? 0) + MODEL_AT.x);
          top.maxY = Math.max(top.maxY, at[1] ?? 0);
          top.maxZ = Math.max(top.maxZ, (at[2] ?? 0) + MODEL_AT.z);
        }
      }
    }
  }
  return { ...box, ...top };
}

interface UserModel {
  readonly model: PlanModelSource;
  readonly carrier: TrackCarrier;
  readonly held: ReadonlyArray<FramedTrackPiece>;
}

function turnedOffTheField(instances: TrackInstances, instance: number): TrackInstances {
  const m = Float64Array.from(instances.matrices);
  const o = instance * INSTANCE_MATRIX_FLOATS;
  const cos = Math.cos(OFF_FIELD_RADIANS);
  const sin = Math.sin(OFF_FIELD_RADIANS);
  for (const column of [0, 2]) {
    const x = m[o + column] ?? 0;
    const z = m[o + 8 + column] ?? 0;
    m[o + column] = cos * x - sin * z;
    m[o + 8 + column] = sin * x + cos * z;
  }
  return { ...instances, matrices: m };
}

function userModel(
  label: string,
  pieces: ReadonlyArray<readonly [string, Pose16]>,
  written: (instances: TrackInstances) => TrackInstances = (instances) => instances,
): UserModel {
  const frame = latticeFrame(MODEL_AT.x, MODEL_AT.z, 0);
  if (!frame) throw new Error("the model is off the lattice");
  const instances = written(instancesAt(bundle, pieces));
  const track = modelTrackEnds(kernel, instances, bundle.parts, bundle.trackCatalog);
  const held = heldPieces(track, frame, 0);
  const model: PlanModelSource = {
    id: 1,
    order: 1,
    handle: {
      chunkKey: chunkKey(chunkOf(MODEL_AT.x), chunkOf(MODEL_AT.z)),
      slot: 0,
      x: MODEL_AT.x,
      z: MODEL_AT.z,
      name: null,
    },
    placeable: { id: `user:${label}`, label },
    box: boundsOf(instances),
    shape: null,
    carried: null,
    facts: emptyFacts(),
    meetings: NO_MEETINGS,
  };
  return {
    model,
    carrier: {
      model,
      layer: 0,
      held: held.length,
      unverified: track.unverified,
      unidentified: track.unidentified,
    },
    held,
  };
}

function place(at: Room, user: UserModel): void {
  at.drawing.syncHeld(user.held, [user.carrier]);
  writeFullRebuild(at.delta, [user.model], at.drawing);
  at.plans.apply(at.delta);
}

function commit(at: Room, change: TrackChange): void {
  at.drawing.applyTrack(change);
  writeTrackChange(at.delta, at.drawing, change);
  at.plans.apply(at.delta);
}

function layFrom(at: Room, start: Pose16, partIds: ReadonlyArray<string>): TrackChange {
  const first = at.drawing.pieceCount;
  return {
    lift: [],
    lay: chainedPoses(bundle, start, partIds).map(([partId, pose], k) => ({
      index: first + k,
      piece: catalogIndex(partId),
      pose,
      yPlates: 0,
      rise: 0,
      layer: 0,
      group: null,
      color: null,
    })),
  };
}

function lifted(change: TrackChange): TrackChange {
  return { lift: change.lay, lay: [] };
}

function planMm(ldu: number): number {
  return Math.round(mmFromLdu(ldu - ORIGIN_CHUNK * CHUNK_LDU));
}

function planAt(xLdu: number, zLdu: number): string {
  return `(${planMm(xLdu)} mm, ${planMm(zLdu)} mm)`;
}

function endLabels(issues: ReadonlyArray<PlanIssue>): ReadonlyArray<string> {
  return issues.map((issue) => issue.message.replace(/^.* on /u, ""));
}

function rows(issues: ReadonlyArray<PlanIssue>) {
  return issues.map(({ rule, severity, placements, message }) => ({
    rule,
    severity,
    placements,
    message,
  }));
}

function endFacing(drawing: TrackDrawing, heading: number): Pose16 {
  const end = drawing.endPoses().find((pose) => pose.heading === heading);
  if (!end) throw new Error(`no open end faces heading ${heading}`);
  return end;
}

function entryOnto(end: Pose16, partId: string): Pose16 {
  const entry = catalogPieceOf(bundle, partId).connectors[0]?.pose;
  if (!entry) throw new Error(`${partId} has no entry`);
  return attachPose16(entry, end);
}

it("reports each open end of a user's model's own track and of laid track in the plan by position, follows a lay and its undo, and clears every row once a loop closes", () => {
  const at = room();
  const run = userModel(
    "My 9V run",
    chainedPoses(bundle, studPose(0n, 0n, 0), [STRAIGHT, STRAIGHT]),
  );
  place(at, run);
  const model = [{ chunkKey: run.carrier.model.handle.chunkKey, slot: 0 }];
  const west = MODEL_AT.x;
  const east = MODEL_AT.x + 32 * STUD_LDU;
  const placed = rows(at.plans.issues(at.planId));

  const onward = layFrom(at, entryOnto(endFacing(at.drawing, 0), STRAIGHT), [STRAIGHT]);
  commit(at, onward);
  const laid = rows(at.plans.issues(at.planId));
  const laidPiece = at.drawing.footprintAt(0).key;
  commit(at, lifted(onward));
  const undone = rows(at.plans.issues(at.planId));

  const loop = [
    ...Array<string>(HALF_TURN_CURVES).fill(CURVE),
    STRAIGHT,
    STRAIGHT,
    ...Array<string>(HALF_TURN_CURVES).fill(CURVE),
  ];
  commit(at, layFrom(at, entryOnto(endFacing(at.drawing, 0), CURVE), loop));

  const openEnd = (x: number, placements: unknown, label: string) => ({
    rule: "trackOpenEnd",
    severity: "error",
    placements,
    message: `Open end at ${planAt(x, MODEL_AT.z)} on ${label}`,
  });
  expect(placed).toEqual([
    openEnd(west, model, `My 9V run ${MODEL_LABEL_AT}`),
    openEnd(east, model, `My 9V run ${MODEL_LABEL_AT}`),
  ]);
  expect(laid).toEqual([
    openEnd(east + 16 * STUD_LDU, [laidPiece], "Train Track 9V Straight #1"),
    openEnd(west, model, `My 9V run ${MODEL_LABEL_AT}`),
  ]);
  expect(undone).toEqual(placed);
  expect(at.plans.issues(at.planId)).toEqual([]);
  expect(at.plans.issueCount(at.planId)).toBe(0);
  expect(at.backend.boxes).toEqual([]);
});

const KINK = planAt(MODEL_AT.x + 16 * STUD_LDU, MODEL_AT.z);
const WEST_END = planAt(MODEL_AT.x, MODEL_AT.z);
const SOUTH_END = planAt(MODEL_AT.x + 16 * STUD_LDU, MODEL_AT.z + 16 * STUD_LDU);

it.each([
  {
    label: "My kinked run",
    pieces: [studPose(0n, 0n, 0), studPose(16n, 0n, 4)],
    open: [WEST_END, SOUTH_END],
    join: `Two ends of My kinked run ${MODEL_LABEL_AT} meet 90° off at ${KINK}`,
  },
  {
    label: "My junction",
    pieces: [studPose(0n, 0n, 0), studPose(16n, 0n, 0), studPose(16n, 0n, 4)],
    open: [WEST_END, planAt(MODEL_AT.x + 32 * STUD_LDU, MODEL_AT.z), SOUTH_END],
    join: `3 ends of My junction ${MODEL_LABEL_AT} meet at ${KINK}`,
  },
])(
  "reports the track ends of $label that meet without joining as one error, and not also as open ends",
  ({ label, pieces, open, join }) => {
    const at = room();
    place(
      at,
      userModel(
        label,
        pieces.map((pose) => [STRAIGHT, pose] as const),
      ),
    );

    expect(
      at.plans.issues(at.planId).map((issue) => [issue.rule, issue.severity, issue.message]),
    ).toEqual([
      ...open.map((end) => [
        "trackOpenEnd",
        "error",
        `Open end at ${end} on ${label} ${MODEL_LABEL_AT}`,
      ]),
      ["trackJoin", "error", join],
    ]);
  },
);

it("counts a point where laid track meets without joining only in a room one of its pieces overlaps, not in the empty corner of their L", () => {
  const at = room();
  at.plans.removeTable(at.planId, at.tableId);
  const corner = { chunk: 1, sizeMm: 80 };
  const layL = () => {
    commit(
      at,
      at.drawing.arrangementChange(
        at.drawing.arrangementOfPiece(catalogIndex(STRAIGHT)),
        studPose(22n, 47n, 0),
        0,
      ),
    );
    commit(
      at,
      at.drawing.arrangementChange(
        at.drawing.arrangementOfPiece(catalogIndex(STRAIGHT)),
        studPose(22n, 47n, 12),
        0,
      ),
    );
  };
  layL();
  const wholeRoom = at.plans.issues(at.planId).map((issue) => issue.rule);
  at.plans.updatePlan(at.planId, {
    originChunkX: corner.chunk,
    originChunkZ: corner.chunk,
    roomWidthMm: corner.sizeMm,
    roomDepthMm: corner.sizeMm,
  });

  expect(wholeRoom.filter((rule) => rule.startsWith("track"))).toEqual([
    "trackOpenEnd",
    "trackOpenEnd",
    "trackJoin",
  ]);
  expect(at.plans.issues(at.planId)).toEqual([]);
  expect(at.backend.boxes).toEqual([]);
});

it("joins a user's model's plastic curves to its straight, so the run lists only its two open ends", () => {
  const at = room();
  const run = chainedPoses(bundle, studPose(0n, 0n, 0), [
    PLASTIC_STRAIGHT,
    PLASTIC_CURVE,
    PLASTIC_CURVE,
  ]);
  const plastic = userModel("My plastic run", run);
  place(at, plastic);
  const [lastPart, lastPose] = run.at(-1) ?? [PLASTIC_CURVE, studPose(0n, 0n, 0)];
  const exit = catalogPieceOf(bundle, lastPart).connectors[1]?.pose;
  if (!exit) throw new Error(`${lastPart} has no exit connector`);
  const far = zeta16ToStuds(composePose16(lastPose, exit).position);
  const farEnd = planAt(MODEL_AT.x + far.x * STUD_LDU, MODEL_AT.z + far.z * STUD_LDU);

  expect(
    at.plans.issues(at.planId).map((issue) => [issue.rule, issue.severity, issue.message]),
  ).toEqual([
    ["trackOpenEnd", "error", `Open end at ${WEST_END} on My plastic run ${MODEL_LABEL_AT}`],
    ["trackOpenEnd", "error", `Open end at ${farEnd} on My plastic run ${MODEL_LABEL_AT}`],
  ]);
});

it("reports as an error that a user's model holds a third-party curve whose connector poses are unverified, with the part and count", () => {
  const at = room();
  place(
    at,
    userModel("My wide run", chainedPoses(bundle, studPose(0n, 0n, 0), [STRAIGHT, WIDE_CURVE])),
  );

  expect(
    at.plans
      .issues(at.planId)
      .filter((issue) => issue.rule === "trackUnverified")
      .map((issue) => [issue.severity, issue.message]),
  ).toEqual([
    [
      "error",
      `My wide run ${MODEL_LABEL_AT} holds 1 × Fx Bricks Curve R56, whose connector poses haven't been verified, so its joins can't be checked`,
    ],
  ]);
});

it("reports as an error that a user's model holds a straight turned off the exact track field, beside the open ends of the straight it was meant to join", () => {
  const at = room();
  place(
    at,
    userModel(
      "My bent run",
      chainedPoses(bundle, studPose(0n, 0n, 0), [STRAIGHT, STRAIGHT]),
      (instances) => turnedOffTheField(instances, 1),
    ),
  );

  expect(
    at.plans.issues(at.planId).map((issue) => [issue.rule, issue.severity, issue.message]),
  ).toEqual([
    ["trackOpenEnd", "error", `Open end at ${WEST_END} on My bent run ${MODEL_LABEL_AT}`],
    ["trackOpenEnd", "error", `Open end at ${KINK} on My bent run ${MODEL_LABEL_AT}`],
    [
      "trackUnidentified",
      "error",
      `My bent run ${MODEL_LABEL_AT} holds 1 × 74746 Train Track 9V Straight, ${UNCHECKED_ENDS}`,
    ],
  ]);
});

it("counts a track row only in a plan whose room holds its piece, keeps the plan's list as it was while track is laid outside the room, and relabels the rows of a thrown switch", () => {
  const at = room();
  commit(
    at,
    at.drawing.arrangementChange(
      at.drawing.arrangementOfPiece(catalogIndex(RIGHT_SWITCH)),
      studPose(FAR_EAST_STUDS, 0n, 0),
      0,
    ),
  );
  const outside = { issues: at.plans.issueCount(at.planId), boxes: at.backend.boxes.length };
  const grownMm = 8000;
  at.plans.updatePlan(at.planId, { roomWidthMm: grownMm });
  at.plans.updateTable(at.planId, at.tableId, {
    rect: { x: 0, z: 0, width: grownMm, depth: ROOM_DEPTH_MM },
  });
  const grown = at.plans.issues(at.planId);
  const boxes = at.backend.boxes;
  commit(
    at,
    at.drawing.arrangementChange(
      at.drawing.arrangementOfPiece(catalogIndex(STRAIGHT)),
      studPose(-FAR_EAST_STUDS, 0n, 0),
      0,
    ),
  );
  const laidOutside = { issues: at.plans.issues(at.planId), boxes: at.backend.boxes };
  const lever = at.drawing.switchLevers()[0];
  const thrown = lever ? at.drawing.switchThrow(lever.placement) : null;
  if (!thrown) throw new Error("the switch has no lever");
  commit(at, thrown.change);

  expect(outside).toEqual({ issues: 0, boxes: 0 });
  expect(endLabels(grown)).toEqual(Array(3).fill("Train Track 9V Switch Right Straight #1"));
  expect(boxes).toHaveLength(3);
  expect(laidOutside.issues).toBe(grown);
  expect(laidOutside.boxes).toBe(boxes);
  expect(endLabels(at.plans.issues(at.planId))).toEqual(
    Array(3).fill("Train Track 9V Switch Right Branching #1"),
  );
});

const ENTRY = 0;
const STRAIGHT_EXIT = 1;
const DIVERGING_EXIT = 2;

function connectorOf(partId: string, connector: number): Pose16 {
  const pose = catalogPieceOf(bundle, partId).connectors[connector]?.pose;
  if (!pose) throw new Error(`${partId} has no connector ${connector}`);
  return pose;
}

function closingRun(at: Room, from: Pose16, to: Pose16): Array<readonly [string, Pose16]> {
  const { kit } = at.drawing;
  const closure = solveClosure(kit, from, to);
  if (closure.kind !== "exact") throw new Error(`no exact closure: ${closure.kind}`);
  return layMoves(from, runMoves(kit, closure.run)).placed.map(
    ({ piece, placement }) => [piece.id, placement] as const,
  );
}

function layAt(at: Room, pieces: ReadonlyArray<readonly [string, Pose16]>): TrackChange {
  const first = at.drawing.pieceCount;
  return {
    lift: [],
    lay: pieces.map(([partId, pose], k) => ({
      index: first + k,
      piece: catalogIndex(partId),
      pose,
      yPlates: 0,
      rise: 0,
      layer: 0,
      group: null,
      color: null,
    })),
  };
}

function throatOfBalloon(): ReadonlyArray<readonly [string, Pose16]> {
  const turnout = studPose(0n, 0n, 0);
  return [
    [RIGHT_SWITCH, turnout],
    [
      STRAIGHT,
      attachPose16(
        connectorOf(STRAIGHT, 1),
        composePose16(turnout, connectorOf(RIGHT_SWITCH, ENTRY)),
      ),
    ],
  ];
}

const SHORTS_POWER = "it turns a train round, which shorts two-rail powered track";
const MARK_ISOLATED = "mark it isolated if it has an insulated section or auto-reverser";

function reversingRows(at: Room) {
  return rows(at.plans.issues(at.planId)).filter(({ rule }) => rule === "trackReversing");
}

it("reports once, as an error, a reversing loop that laid track closes through the switch a user's own model holds, on the table it turns on, with its pieces, why it's an error and what clears it, framing every laid piece and the model, and clears it while any piece of the loop is lifted", () => {
  const at = room();
  const throat = userModel("My balloon throat", throatOfBalloon());
  place(at, throat);
  const loop = layAt(at, closingRun(at, endFacing(at.drawing, 0), endFacing(at.drawing, 1)));
  commit(at, loop);
  const closed = reversingRows(at);
  const middle = loop.lay[Math.floor(loop.lay.length / 2)];
  if (!middle) throw new Error("the loop laid nothing");
  commit(at, { lift: [middle], lay: [] });
  const broken = reversingRows(at);
  commit(at, { lift: [], lay: [middle] });

  expect(closed).toEqual([
    {
      rule: "trackReversing",
      severity: "error",
      placements: [
        ...loop.lay.map(({ index }) => at.drawing.footprintAt(index).key),
        { chunkKey: throat.model.handle.chunkKey, slot: 0 },
      ],
      message: `Reversing loop on Table (${loop.lay.length + 1} pieces): ${SHORTS_POWER} · ${MARK_ISOLATED}`,
    },
  ]);
  expect(broken).toEqual([]);
  expect(reversingRows(at)).toEqual(closed);
});

it("reports once, as an error, a user's own model that holds a whole balloon loop, counting the loop's pieces inside the model and framing the model once", () => {
  const at = room();
  const throat = throatOfBalloon();
  const [turnout] = throat;
  if (!turnout) throw new Error("no switch");
  const loop = closingRun(
    at,
    composePose16(turnout[1], connectorOf(RIGHT_SWITCH, STRAIGHT_EXIT)),
    composePose16(turnout[1], connectorOf(RIGHT_SWITCH, DIVERGING_EXIT)),
  );
  place(at, userModel("My balloon", [...throat, ...loop]));

  expect(reversingRows(at)).toEqual([
    {
      rule: "trackReversing",
      severity: "error",
      placements: [{ chunkKey: chunkKey(chunkOf(MODEL_AT.x), chunkOf(MODEL_AT.z)), slot: 0 }],
      message: `Reversing loop on Table (${loop.length + 1} pieces): ${SHORTS_POWER} · ${MARK_ISOLATED}`,
    },
  ]);
});

function connectorEnd(partId: string, pose: Pose16, connector: number): Pose16 {
  const local = catalogPieceOf(bundle, partId).connectors[connector]?.pose;
  if (!local) throw new Error(`${partId} has no connector ${connector}`);
  return composePose16(pose, local);
}

function planAtEnd(end: Pose16): string {
  const studs = zeta16ToStuds(end.position);
  return planAt(MODEL_AT.x + studs.x * STUD_LDU, MODEL_AT.z + studs.z * STUD_LDU);
}

it("warns, rather than errs, at the end of a dead-end siding a train can run into from a user's own loop, and keeps an open end an error where a train only reaches it by reversing or the loop has a gap", () => {
  const BRANCH = 2;
  const loopOf = (straights: number) =>
    chainedPoses(bundle, studPose(0n, 0n, 0), [
      RIGHT_SWITCH,
      ...Array<string>(HALF_TURN_CURVES).fill(CURVE),
      ...Array<string>(straights).fill(STRAIGHT),
      ...Array<string>(HALF_TURN_CURVES).fill(CURVE),
    ]);
  const checked = (label: string, loop: ReadonlyArray<readonly [string, Pose16]>) => {
    const [, switchPose] = loop[0] ?? [RIGHT_SWITCH, studPose(0n, 0n, 0)];
    const stub = entryOnto(connectorEnd(RIGHT_SWITCH, switchPose, BRANCH), STRAIGHT);
    const at = room();
    place(at, userModel(label, [...loop, [STRAIGHT, stub]]));
    return {
      issues: at.plans
        .issues(at.planId)
        .filter((issue) => issue.rule === "trackOpenEnd")
        .map((issue) => [issue.severity, issue.message])
        .toSorted(),
      stubEnd: planAtEnd(connectorEnd(STRAIGHT, stub, 1)),
    };
  };
  const yard = checked("My loop with a siding", loopOf(2));
  const loop = loopOf(2);
  const [, switchPose] = loop[0] ?? [RIGHT_SWITCH, studPose(0n, 0n, 0)];
  const turned = catalogPieceOf(bundle, RIGHT_SWITCH).connectors[1]?.pose;
  if (!turned) throw new Error(`${RIGHT_SWITCH} has no straight leg`);
  const second = attachPose16(turned, connectorEnd(RIGHT_SWITCH, switchPose, BRANCH));
  const forward = entryOnto(connectorEnd(RIGHT_SWITCH, second, 0), STRAIGHT);
  const reversing = entryOnto(connectorEnd(RIGHT_SWITCH, second, BRANCH), STRAIGHT);
  const kickbackAt = room();
  place(
    kickbackAt,
    userModel("My loop with a kickback", [
      ...loop,
      [RIGHT_SWITCH, second],
      [STRAIGHT, forward],
      [STRAIGHT, reversing],
    ]),
  );
  const kickback = kickbackAt.plans
    .issues(kickbackAt.planId)
    .filter((issue) => issue.rule === "trackOpenEnd")
    .map((issue) => [issue.severity, issue.message])
    .toSorted();
  const kickbackOn = `on My loop with a kickback ${MODEL_LABEL_AT}`;
  const brokenLoop = loopOf(1);
  const broken = checked("My broken loop with a siding", brokenLoop);
  const [lastPart, lastPose] = brokenLoop.at(-1) ?? [CURVE, studPose(0n, 0n, 0)];
  const brokenOn = `on My broken loop with a siding ${MODEL_LABEL_AT}`;

  expect(yard.issues).toEqual([
    ["warning", `Dead-end siding at ${yard.stubEnd} on My loop with a siding ${MODEL_LABEL_AT}`],
  ]);
  expect(kickback).toEqual(
    [
      [
        "warning",
        `Dead-end siding at ${planAtEnd(connectorEnd(STRAIGHT, forward, 1))} ${kickbackOn}`,
      ],
      ["error", `Open end at ${planAtEnd(connectorEnd(STRAIGHT, reversing, 1))} ${kickbackOn}`],
    ].toSorted(),
  );
  expect(broken.issues).toEqual(
    [
      ["error", `Open end at ${planAtEnd(connectorEnd(lastPart, lastPose, 1))} ${brokenOn}`],
      [
        "error",
        `Open end at ${planAtEnd(connectorEnd(RIGHT_SWITCH, studPose(0n, 0n, 0), 0))} ${brokenOn}`,
      ],
      ["error", `Open end at ${broken.stubEnd} ${brokenOn}`],
    ].toSorted(),
  );
});

function ovalOf(straight: string, curve: string): ReadonlyArray<string> {
  const side = Array<string>(2).fill(straight);
  const end = Array<string>(HALF_TURN_CURVES).fill(curve);
  return [...side, ...end, ...side, ...end];
}

function mixedPowerRows(at: Room) {
  return rows(at.plans.issues(at.planId)).filter(({ rule }) => rule === "trackMixedPower");
}

it("warns once that a user's own loop of 9V curves and plastic straights mixes powered and unpowered rails, naming the model, at the lowest joint where the rails change", () => {
  const at = room();
  place(
    at,
    userModel(
      "My mixed loop",
      chainedPoses(bundle, studPose(0n, 0n, 0), ovalOf(PLASTIC_STRAIGHT, CURVE)),
    ),
  );

  expect(rows(at.plans.issues(at.planId)).filter(({ severity }) => severity === "error")).toEqual(
    [],
  );
  expect(mixedPowerRows(at)).toEqual([
    {
      rule: "trackMixedPower",
      severity: "warning",
      placements: [{ chunkKey: chunkKey(chunkOf(MODEL_AT.x), chunkOf(MODEL_AT.z)), slot: 0 }],
      message: `Powered and unpowered rails in one loop through My mixed loop ${MODEL_LABEL_AT}, ${WEST_END}`,
    },
  ]);
});

it("warns that a user's own loop of 12V track with one 4.5V straight in it mixes powered and unpowered rails, reading the 12V pieces' contact strips as their rails' colour", () => {
  const at = room();
  const [, ...rest] = ovalOf(TWELVE_VOLT_STRAIGHT, TWELVE_VOLT_CURVE);
  place(
    at,
    userModel(
      "My 12V loop",
      chainedPoses(bundle, studPose(0n, 0n, 0), [FOUR_AND_A_HALF_VOLT_STRAIGHT, ...rest]),
    ),
  );

  expect(mixedPowerRows(at)).toEqual([
    {
      rule: "trackMixedPower",
      severity: "warning",
      placements: [{ chunkKey: chunkKey(chunkOf(MODEL_AT.x), chunkOf(MODEL_AT.z)), slot: 0 }],
      message: `Powered and unpowered rails in one loop through My 12V loop ${MODEL_LABEL_AT}, ${WEST_END}`,
    },
  ]);
});

it.each([
  ["a loop of 9V track alone", ovalOf(STRAIGHT, CURVE)],
  [
    "an open run of 9V and plastic track",
    [
      STRAIGHT,
      PLASTIC_STRAIGHT,
      ...Array<string>(HALF_TURN_CURVES / 2).fill(CURVE),
      PLASTIC_STRAIGHT,
    ],
  ],
])("doesn't warn about mixed power in a user's own model holding %s", (_name, partIds) => {
  const at = room();
  place(at, userModel("My track", chainedPoses(bundle, studPose(0n, 0n, 0), partIds)));

  expect(mixedPowerRows(at)).toEqual([]);
});
