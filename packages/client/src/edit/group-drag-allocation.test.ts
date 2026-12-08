import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import {
  MateReport,
  type ConnectionSolver,
  type ModelConnectors,
  type PlacementPose,
} from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { Session } from "node:inspector/promises";
import { expect, it } from "vitest";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { PlacementSearch } from "../connect/placement-search.ts";
import { liftedBy, translated } from "./group-transform.ts";
import { posedBox } from "./placed-chunks.ts";
import {
  importUsersBricks,
  startAimedEditor,
  type AimedBackend,
  type AimedEngine,
} from "./aimed-editor.test-support.ts";

const BASES = 9;
const COLUMNS = 3;
const BASEPLATE_LDU = 640;
const BASEPLATES_ACROSS = 4;
const BASEPLATES_DEEP = 2;
const SPACING_X_LDU = 2800;
const SPACING_Z_LDU = 1400;
const BASE_CENTRE_X_LDU = 960;
const BASE_CENTRE_Z_LDU = 320;
const BRICK_ON = [0, 4];
const MY_BRICK = "my-red-brick.ldr";
const STUD_LDU = 20;
const STUD_STEPS: ReadonlyArray<readonly [number, number]> = [
  [STUD_LDU, 0],
  [2 * STUD_LDU, 0],
  [2 * STUD_LDU, STUD_LDU],
  [STUD_LDU, STUD_LDU],
  [0, STUD_LDU],
  [-STUD_LDU, STUD_LDU],
  [-STUD_LDU, 0],
  [-STUD_LDU, -STUD_LDU],
];
const AIM_NDC_X = 0.000_3;
const AIM_NDC_Y = -0.000_7;
const DRAG_WINDOWS = { windowCalls: 50, warmWindows: 80, windows: 7, confirmCalls: 8000 };
const AIM_WINDOWS = { windowCalls: 1000, warmWindows: 20, windows: 7 };
const QUIET_WINDOW: HeapAllocation = { young: 0, old: 0, collections: 0 };
const CHECK_COUNT_AND_WITHDRAW_TIMEOUT_MS = 240_000;
const ENGINES: ReadonlyArray<AimedEngine> = ["TypeScript volumes", "layout module"];
const AIM_AND_BOX_TIMEOUT_MS = 40_000;
const PROFILED_MOVES = 400;
const ALLOCATION_SAMPLING_BYTES = 256;
const ALLOCATING_STACKS = 8;
const FRAMES_PER_STACK = 5;
const NO_FRAMES: ReadonlyArray<string> = [];
const POSE_SHAPE_TAGS = ["first", "second", "third", "fourth", "fifth"];
const HALF_LDU = 0.5;
const CLEAR_OF_EVERY_BRICK_PLATES = 30;
const TABLE_TOP_Y_PLATES = 0;

function displayBase(k: number): ReadonlyArray<string> {
  const lines: string[] = [];
  for (let i = 0; i < BASEPLATES_ACROSS; i++) {
    for (let j = 0; j < BASEPLATES_DEEP; j++) {
      lines.push(
        `1 ${k + 1} ${i * BASEPLATE_LDU} 0 ${j * BASEPLATE_LDU} 1 0 0 0 1 0 0 0 1 3811.dat`,
      );
    }
  }
  return lines;
}

function siteOf(k: number): { readonly x: number; readonly z: number } {
  return {
    x: ((k % COLUMNS) - 1) * SPACING_X_LDU,
    z: (Math.floor(k / COLUMNS) - 1) * SPACING_Z_LDU,
  };
}

function centreOf(k: number): { readonly x: number; readonly z: number } {
  const site = siteOf(k);
  return { x: site.x + BASE_CENTRE_X_LDU, z: site.z + BASE_CENTRE_Z_LDU };
}

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

async function holdingMyNineBases(engine: AimedEngine = "TypeScript volumes") {
  const { editor, backend, bodies, solver } = await startAimedEditor(engine);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const holeWorldStarted = await editor["holePins"].start();
  for (let k = 0; k < BASES; k++) {
    const base = await importUsersBricks(editor, `my-display-base-${k}.ldr`, displayBase(k));
    const site = siteOf(k);
    await placeAt(editor, backend, base, site.x, site.z);
  }
  const brick = await importUsersBricks(editor, MY_BRICK, [
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ]);
  for (const k of BRICK_ON) {
    const centre = centreOf(k);
    await placeAt(editor, backend, brick, centre.x, centre.z - BASEPLATE_LDU / 2);
  }
  editor.chooseItem(null);
  const first = centreOf(0);
  backend.aim(first.x, first.z);
  editor.click(0, 0, 0);
  for (let k = 1; k < BASES; k++) {
    const centre = centreOf(k);
    backend.aim(centre.x, centre.z);
    editor.toggleSelected(0, 0);
  }
  const grab = centreOf(BRICK_ON[1] ?? 0);
  backend.aim(grab.x, grab.z);
  editor.selectDragStart(0, 0, false);
  backend.aim(grab.x + STUD_LDU, grab.z);
  editor.selectDragMove(0, 0);
  const held = editor["gesture"];
  if (held?.kind !== "move" || held.frameModel === null) {
    throw new Error("my nine display bases aren't held");
  }
  return {
    editor,
    backend,
    bodies,
    solver,
    held,
    frameModel: held.frameModel,
    grab,
    holeWorldStarted,
  };
}

interface AllocationNode {
  readonly selfSize: number;
  readonly callFrame: {
    readonly functionName: string;
    readonly url: string;
  };
  readonly children: ReadonlyArray<AllocationNode>;
}

function isQuiet(window: HeapAllocation): boolean {
  return (
    window.young === QUIET_WINDOW.young &&
    window.old === QUIET_WINDOW.old &&
    window.collections === QUIET_WINDOW.collections
  );
}

function frameName({ callFrame }: AllocationNode): string {
  const file = callFrame.url.slice(callFrame.url.lastIndexOf("/") + 1);
  return `${callFrame.functionName || "(anonymous)"} (${file})`;
}

function allocatingStacks(
  node: AllocationNode,
  callers: ReadonlyArray<string>,
  out: Map<string, number>,
): void {
  const stack = [frameName(node), ...callers].slice(0, FRAMES_PER_STACK);
  if (node.selfSize > 0) {
    const key = stack.join(" < ");
    out.set(key, (out.get(key) ?? 0) + node.selfSize);
  }
  for (const child of node.children) allocatingStacks(child, stack, out);
}

async function topAllocatingFrames(
  move: () => void,
  moves: number,
): Promise<ReadonlyArray<string>> {
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.enable");
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: ALLOCATION_SAMPLING_BYTES,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let call = 0; call < moves; call++) move();
  const { profile } = await session.post("HeapProfiler.stopSampling");
  session.disconnect();
  const stacks = new Map<string, number>();
  allocatingStacks(profile.head, [], stacks);
  return [...stacks]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, ALLOCATING_STACKS)
    .map(([stack, bytes]) => `${(bytes / moves).toFixed(1)} B a move: ${stack}`);
}

function poseOfAnotherShape<P extends PlacementPose>(pose: P, tag: string): P {
  const shaped = { ...pose, [tag]: 0, x: pose.x + HALF_LDU, z: pose.z + HALF_LDU };
  shaped.x = pose.x;
  shaped.z = pose.z;
  return shaped;
}

function meetMorePoseShapesThanV8KeepsPolymorphic(
  solver: ConnectionSolver,
  connectors: ModelConnectors,
  pose: PlacementPose,
): number {
  const report = new MateReport();
  let mates = 0;
  for (const tag of POSE_SHAPE_TAGS) {
    solver.evaluate(connectors, poseOfAnotherShape(pose, tag), report);
    mates += report.count;
  }
  return mates;
}

function targetsOf<P extends PlacementPose>(held: {
  readonly models: ReadonlyArray<{ readonly pose: P }>;
}) {
  return STUD_STEPS.map(([dx, dz]) => ({
    modelPoses: held.models.map((member) => translated(member.pose, dx, dz)),
    piecePoses: [],
  }));
}

it.each(ENGINES)(
  "checks a held group of a user's nine display bases for collisions stud after stud, counts the joins it would leave and withdraws it for the proposal search, allocating nothing in either generation and collecting nothing once warm, even after the connection solver has met more pose shapes with double coordinates than V8 keeps polymorphic, with its bodies in the %s and the hole world started wherever the layout module brings its pins plugin",
  async (engine) => {
    const { editor, bodies, solver, held, frameModel, holeWorldStarted } =
      await holdingMyNineBases(engine);
    const search = editor["search"];
    const withheld = editor["heldSearchIds"](held.exempt);
    const frame = held.models[frameModel];
    if (!frame) throw new Error("the held group lost its frame model");
    const frameConnectors = editor["connectedOf"](frame.placeable).model;
    const targets = targetsOf(held);
    const frameMates = new MateReport();
    const shapedMates = meetMorePoseShapesThanV8KeepsPolymorphic(
      solver,
      frameConnectors,
      frame.pose,
    );
    let step = 0;
    let mated = 0;
    let refused = 0;
    const evaluateFrame = (): void => {
      const target = targets[step]?.modelPoses[frameModel];
      if (target) search.evaluate(frameConnectors, target, frameMates);
    };
    const move = (): void => {
      const target = targets[step];
      if (!target) return;
      if (editor["groupRefusal"](held, target) !== null) refused++;
      editor["countLeftJoints"](held, target.modelPoses);
      search.withdrawn(withheld, evaluateFrame);
      mated += frameMates.count;
      step = (step + 1) % targets.length;
    };

    const windows = allocationWindows(move, DRAG_WINDOWS);
    const reading = {
      onKernel: bodies.onKernel,
      holeWorldStarted,
      heldModels: held.models.length,
      framesMated: mated > 0,
      shapedMated: shapedMates > 0,
      refused,
      windows,
    };
    const allocatingFrames = windows.every(isQuiet)
      ? NO_FRAMES
      : await topAllocatingFrames(move, PROFILED_MOVES);

    expect({ ...reading, allocatingFrames }).toEqual({
      onKernel: engine === "layout module",
      holeWorldStarted: engine === "layout module",
      heldModels: BASES,
      framesMated: true,
      shapedMated: true,
      refused: 0,
      windows: Array.from({ length: DRAG_WINDOWS.windows }, () => QUIET_WINDOW),
      allocatingFrames: NO_FRAMES,
    });
  },
  CHECK_COUNT_AND_WITHDRAW_TIMEOUT_MS,
);

it(
  "aims a held group of a user's nine display bases stud after stud from a fractional pointer, finding the top it rests on, its shift and the assist reach, allocating nothing in either generation and collecting nothing once warm",
  async () => {
    const { editor, backend, held, grab } = await holdingMyNineBases();
    const loaded = held.models.length;
    let step = 0;
    const aim = (): void => {
      const pair = STUD_STEPS[step];
      backend.aim(grab.x + (pair?.[0] ?? 0), grab.z + (pair?.[1] ?? 0));
      editor["groundHit"](AIM_NDC_X, AIM_NDC_Y);
      editor["heldAimKept"](held, loaded);
      step = (step + 1) % STUD_STEPS.length;
    };

    const windows = allocationWindows(aim, AIM_WINDOWS);

    expect(windows).toEqual(Array.from({ length: AIM_WINDOWS.windows }, () => QUIET_WINDOW));
  },
  AIM_AND_BOX_TIMEOUT_MS,
);

it(
  "builds the selection boxes of a held group of a user's nine display bases stud after stud into the boxes it reuses, one box per member at its target, allocating nothing in either generation and collecting nothing once warm",
  async () => {
    const { editor, held } = await holdingMyNineBases();
    const targets = targetsOf(held);
    const lead = held.models[0];
    if (!lead) throw new Error("the held group has no models");
    const leadMinX = Float64Array.from(targets, ({ modelPoses }) => {
      const pose = modelPoses[0] ?? lead.pose;
      return posedBox(lead.placeable.box, pose.x, pose.z, pose.yPlates * PLATE_LDU, pose.rot).minX;
    });
    let step = 0;
    let boxed = 0;
    let astray = 0;
    const box = (): void => {
      const target = targets[step];
      if (target) {
        const boxes = editor["placedBoxes"](held.pieces, target);
        if (boxes.length !== held.models.length || boxes[0]?.minX !== leadMinX[step]) astray++;
        boxed += boxes.length;
      }
      step = (step + 1) % targets.length;
    };

    const windows = allocationWindows(box, AIM_WINDOWS);

    expect({ boxed: boxed > 0, astray, windows }).toEqual({
      boxed: true,
      astray: 0,
      windows: Array.from({ length: AIM_WINDOWS.windows }, () => QUIET_WINDOW),
    });
  },
  AIM_AND_BOX_TIMEOUT_MS,
);

it(
  "checks whether a held display base of a user's nine, lifted clear of every brick, is carried, allocating nothing in either generation and collecting nothing once warm, even when the pose it's given has double coordinates and the connection solver has met more pose shapes than V8 keeps polymorphic, with its bodies in the layout module",
  async () => {
    const { editor, solver, held, frameModel } = await holdingMyNineBases("layout module");
    const search = editor["search"];
    if (!(search instanceof PlacementSearch)) {
      throw new Error("the placement search token is bound to another class");
    }
    const frame = held.models[frameModel];
    if (!frame) throw new Error("the held group lost its frame model");
    const frameConnectors = editor["connectedOf"](frame.placeable).model;
    const shapedMates = meetMorePoseShapesThanV8KeepsPolymorphic(
      solver,
      frameConnectors,
      frame.pose,
    );
    const lifted = liftedBy(frame.pose, CLEAR_OF_EVERY_BRICK_PLATES);
    const first = search["support"](frameConnectors, lifted, TABLE_TOP_Y_PLATES);
    let changed = 0;
    const check = (): void => {
      if (search["support"](frameConnectors, lifted, TABLE_TOP_Y_PLATES) !== first) changed++;
    };

    const windows = allocationWindows(check, DRAG_WINDOWS);
    const allocatingFrames = windows.every(isQuiet)
      ? NO_FRAMES
      : await topAllocatingFrames(check, PROFILED_MOVES);

    expect({
      shapedMated: shapedMates > 0,
      supportSteady: changed === 0,
      windows,
      allocatingFrames,
    }).toEqual({
      shapedMated: true,
      supportSteady: true,
      windows: Array.from({ length: DRAG_WINDOWS.windows }, () => QUIET_WINDOW),
      allocatingFrames: NO_FRAMES,
    });
  },
  CHECK_COUNT_AND_WITHDRAW_TIMEOUT_MS,
);
