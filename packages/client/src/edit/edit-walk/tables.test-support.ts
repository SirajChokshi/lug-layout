import {
  lowestFreeName,
  mmRectInWorld,
  roomOriginCentredOn,
  type EndMark,
  type LduRect,
  type MmRect,
  type PlanIssue,
  type PlanRegion,
  type TableTop,
  type TableType,
  type TrackEndPoint,
} from "@brr/domain";
import type { IPlanService, PlanPatch, TableTypeInput } from "../../plan/plan-service.ts";
import { planTally, planVerdict, planVerdictText } from "../../plan/plan-verdict.ts";
import { shortTableTypes, tableShortText } from "../../plan/table-owned.ts";
import { CONTRIBUTOR_ROSTER, PLAN_SERVICE } from "../../tokens.ts";
import { chosen } from "../editor-choice.test-support.ts";
import {
  STUD,
  below,
  pick,
  settled,
  snapshotWhen,
  sortedJson,
  spot,
  aimed,
  dragged,
  type Ground,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type Edge = "minX" | "maxX" | "minZ" | "maxZ";
type Grab = "middle" | Edge;
type TableField = "x" | "z" | "width" | "depth" | "heightMm";
type PlanField = "name" | "roomWidthMm" | "roomDepthMm" | "maxOverhangMm" | "maxReachMm";
type Fixture = "rooms" | "obstacles";
type TypePatch = Partial<TableTypeInput>;

type TableStep =
  | { readonly op: "plan-new"; readonly at: Ground; readonly room: Ground }
  | { readonly op: "check-layout" }
  | { readonly op: "draw-table"; readonly from: Ground; readonly to: Ground }
  | {
      readonly op: "stamp-table";
      readonly type: number;
      readonly at: Ground;
      readonly turned: boolean;
    }
  | { readonly op: "add-table"; readonly plan: number }
  | { readonly op: "drag-table"; readonly table: number; readonly grab: Grab; readonly by: Ground }
  | {
      readonly op: "set-table";
      readonly plan: number;
      readonly table: number;
      readonly field: TableField;
      readonly value: number;
    }
  | {
      readonly op: "turn-table";
      readonly plan: number;
      readonly table: number;
      readonly tool: boolean;
    }
  | {
      readonly op: "remove-table";
      readonly plan: number;
      readonly table: number;
      readonly tool: boolean;
    }
  | {
      readonly op: "set-plan";
      readonly plan: number;
      readonly field: PlanField;
      readonly value: string | number;
    }
  | { readonly op: "delete-plan"; readonly plan: number }
  | { readonly op: "follow-plan"; readonly plan: number }
  | {
      readonly op: "join-tables";
      readonly plan: number;
      readonly joint: number;
      readonly oneTop: boolean;
    }
  | {
      readonly op: "own-table";
      readonly plan: number;
      readonly table: number;
      readonly builder: number | null;
    }
  | {
      readonly op: "mark-end";
      readonly plan: number;
      readonly end: number;
      readonly kind: EndMark | null;
    }
  | {
      readonly op: "mark-loop";
      readonly plan: number;
      readonly loop: number;
      readonly isolated: boolean;
    }
  | { readonly op: "add-fixture"; readonly plan: number; readonly list: Fixture }
  | {
      readonly op: "set-fixture";
      readonly plan: number;
      readonly list: Fixture;
      readonly item: number;
      readonly rect: MmRect;
    }
  | {
      readonly op: "remove-fixture";
      readonly plan: number;
      readonly list: Fixture | "aisles";
      readonly item: number;
    }
  | { readonly op: "draw-aisle"; readonly from: Ground; readonly to: Ground }
  | { readonly op: "add-table-type"; readonly type: TableTypeInput }
  | { readonly op: "set-table-type"; readonly type: number; readonly patch: TypePatch }
  | { readonly op: "remove-table-type"; readonly type: number }
  | { readonly op: "fill-tables"; readonly model: string; readonly turns: number }
  | {
      readonly op: "fill-area";
      readonly model: string;
      readonly from: Ground;
      readonly to: Ground;
    };

const TABLE_OPS: ReadonlySet<string> = new Set([
  "plan-new",
  "check-layout",
  "draw-table",
  "stamp-table",
  "add-table",
  "drag-table",
  "set-table",
  "turn-table",
  "remove-table",
  "set-plan",
  "delete-plan",
  "follow-plan",
  "join-tables",
  "own-table",
  "mark-end",
  "mark-loop",
  "add-fixture",
  "set-fixture",
  "remove-fixture",
  "draw-aisle",
  "add-table-type",
  "set-table-type",
  "remove-table-type",
  "fill-tables",
  "fill-area",
]);

function isTableStep(step: WalkStep): step is TableStep {
  return TABLE_OPS.has(step.op);
}

const GRID = 8 * STUD;
const MM_PER_GRID = 64;
const ROOMS_MM: ReadonlyArray<Ground> = [
  [4000, 3000],
  [2560, 1920],
  [1280, 1280],
];
const TABLE_SPANS = [2, 3, 4, 6, 8];
const SHIFTS = [-4, -2, -1, 1, 2, 4];
const HEIGHTS_MM = [600, 750, 900];
const LIMITS_MM = [0, 16, 64, 400, 750];
const PLAN_NAMES = ["Club hall", "Show floor", "Loft"];
const TYPE_NAMES = ["Club table", "Door blank", "Trestle"];
const TYPE_COLORS = ["#b58b5a", "#4477aa", "#225522"];
const TYPE_SIDES_MM = [640, 1280, 1920];
const FILLERS = ["my-baseplate.ldr", "my-baseplate.ldr", "my-road.ldr", "my-brick.ldr"];
const MOST_PLANS = 3;
const MOST_TABLES = 6;
const MOST_TYPES = 3;
const MOST_FIXTURES = 2;

function plansOf(session: WalkSession): IPlanService {
  return session.container.get(PLAN_SERVICE);
}

function byPlace(a: TableTop, b: TableTop): number {
  return (
    a.surface.minX - b.surface.minX ||
    a.surface.minZ - b.surface.minZ ||
    a.surface.maxX - b.surface.maxX ||
    a.surface.maxZ - b.surface.maxZ ||
    a.number - b.number
  );
}

function topsOf(plans: IPlanService, region: PlanRegion): ReadonlyArray<TableTop> {
  return plans.regionView(region.id).tables.toSorted(byPlace);
}

function endsToMark(plans: IPlanService, region: PlanRegion): ReadonlyArray<TrackEndPoint> {
  return [
    ...plans.issues(region.id).flatMap(({ end }) => (end ? [end] : [])),
    ...plans.markedEnds(region.id),
  ]
    .map(({ x, z }) => ({ x, z }))
    .toSorted((a, b) => a.x - b.x || a.z - b.z);
}

function loopsToMark(plans: IPlanService, region: PlanRegion, isolated: boolean) {
  return (
    isolated
      ? plans.issues(region.id).flatMap(({ loop }) => (loop ? [loop] : []))
      : plans.isolatedLoops(region.id)
  )
    .map(({ pieces }) => pieces)
    .toSorted((a, b) => (sortedJson(a) < sortedJson(b) ? -1 : 1));
}

function followed(plans: IPlanService): PlanRegion | null {
  const id = plans.activePlanId();
  return plans.plans().find((region) => region.id === id) ?? null;
}

function hovered(session: WalkSession, top: TableTop): void {
  const { minX, maxX, minZ, maxZ } = top.surface;
  aimed(session, [(minX + maxX) / 2, (minZ + maxZ) / 2]);
}

function grabbed(top: TableTop, grab: Grab): Ground {
  const { minX, maxX, minZ, maxZ } = top.surface;
  const middle: Ground = [(minX + maxX) / 2, (minZ + maxZ) / 2];
  switch (grab) {
    case "middle":
      return middle;
    case "minX":
      return [minX, middle[1]];
    case "maxX":
      return [maxX, middle[1]];
    case "minZ":
      return [middle[0], minZ];
    case "maxZ":
      return [middle[0], maxZ];
    default: {
      const unhandled: never = grab;
      throw new Error(`unhandled grab ${String(unhandled)}`);
    }
  }
}

async function filled(
  session: WalkSession,
  model: string,
  lay: () => Promise<void> | void,
): Promise<void> {
  const { editor } = session;
  const item = session.items.get(model);
  if (item === undefined) return;
  await chosen(editor, item);
  await lay();
  await settled(editor);
  editor.chooseItem(null);
}

async function apply(session: WalkSession, step: TableStep): Promise<void> {
  const { editor } = session;
  const plans = plansOf(session);
  const regions = plans.plans();
  const types = plans.tableTypes();
  const region = "plan" in step ? regions[step.plan] : undefined;
  editor.chooseItem(null);
  switch (step.op) {
    case "plan-new":
      plans.createPlan({
        name: lowestFreeName("Plan", regions),
        roomWidthMm: step.room[0],
        roomDepthMm: step.room[1],
        ...roomOriginCentredOn(step.at[0], step.at[1], step.room[0], step.room[1]),
      });
      return;
    case "check-layout":
      if (regions.length === 0) editor.checkLayout();
      return;
    case "draw-table":
      editor.setTableTool(true);
      dragged(session, step.from, step.to);
      editor.setTableTool(false);
      return;
    case "stamp-table": {
      const type = types[step.type];
      if (!type) return;
      editor.armTableType(type.id);
      if (step.turned) editor.rotate(0);
      dragged(session, step.at, step.at);
      editor.armTableType(null);
      editor.setTableTool(false);
      return;
    }
    case "add-table":
      if (region) plans.addNextTable(region.id);
      return;
    case "drag-table": {
      const active = followed(plans);
      const top = active && topsOf(plans, active)[step.table];
      if (!top) return;
      const from = grabbed(top, step.grab);
      editor.setTableTool(true);
      dragged(session, from, [from[0] + step.by[0], from[1] + step.by[1]]);
      editor.setTableTool(false);
      return;
    }
    case "set-table": {
      const top = region && topsOf(plans, region)[step.table];
      const table = region?.footprint.tables.find((candidate) => candidate.id === top?.id);
      if (!region || !table) return;
      const patch =
        step.field === "heightMm"
          ? { heightMm: step.value }
          : { rect: { ...table.rect, [step.field]: step.value } };
      plans.updateTable(region.id, table.id, patch);
      return;
    }
    case "turn-table":
    case "remove-table": {
      const top = region && topsOf(plans, region)[step.table];
      if (!region || !top) return;
      if (!step.tool || region.id !== plans.activePlanId()) {
        if (step.op === "turn-table") plans.turnTable(region.id, top.id);
        else plans.removeTable(region.id, top.id);
        return;
      }
      editor.setTableTool(true);
      hovered(session, top);
      if (step.op === "turn-table") editor.rotate(0);
      else editor.deleteSelection(0);
      editor.setTableTool(false);
      return;
    }
    case "set-plan": {
      if (!region) return;
      const patch: PlanPatch = { [step.field]: step.value };
      plans.updatePlan(region.id, patch);
      return;
    }
    case "delete-plan":
      if (region) plans.removePlan(region.id);
      return;
    case "follow-plan":
      if (region) plans.activatePlan(region.id);
      return;
    case "join-tables": {
      const joint = region && plans.tableJoints(region.id)[step.joint];
      if (region && joint) plans.joinTables(region.id, joint.low, joint.high, step.oneTop);
      return;
    }
    case "own-table": {
      const top = region && topsOf(plans, region)[step.table];
      if (!region || !top) return;
      const builders = session.container.get(CONTRIBUTOR_ROSTER).contributors();
      const owner = step.builder === null ? null : builders[step.builder]?.id;
      if (owner !== undefined) plans.setTableOwner(region.id, top.id, owner);
      return;
    }
    case "mark-end": {
      const end = region && endsToMark(plans, region)[step.end];
      if (region && end) plans.markEnd(region.id, end, step.kind);
      return;
    }
    case "mark-loop": {
      const loop = region && loopsToMark(plans, region, step.isolated)[step.loop];
      if (region && loop) plans.markLoopIsolated(region.id, loop, step.isolated);
      return;
    }
    case "add-fixture": {
      if (!region) return;
      const { rooms, obstacles, roomWidthMm, roomDepthMm } = region.footprint;
      if (step.list === "rooms") {
        plans.addVenueItem(region.id, "rooms", {
          name: `Room ${rooms.length + 1}`,
          rect: { x: 0, z: 0, width: roomWidthMm, depth: roomDepthMm },
        });
        return;
      }
      plans.addVenueItem(region.id, "obstacles", {
        name: `Obstacle ${obstacles.length + 1}`,
        rect: { x: 0, z: 0, width: 400, depth: 400 },
        kind: "pillar",
      });
      return;
    }
    case "set-fixture": {
      const item = region?.footprint[step.list][step.item];
      if (region && item) plans.updateVenueItem(region.id, step.list, item.id, { rect: step.rect });
      return;
    }
    case "remove-fixture": {
      const item = region?.footprint[step.list][step.item];
      if (region && item) plans.removeVenueItem(region.id, step.list, item.id);
      return;
    }
    case "draw-aisle":
      editor.armAisles(true);
      dragged(session, step.from, step.to);
      editor.armAisles(false);
      editor.setTableTool(false);
      return;
    case "add-table-type":
      plans.addTableType(step.type);
      return;
    case "set-table-type": {
      const type = types[step.type];
      if (type) plans.updateTableType(type.id, step.patch);
      return;
    }
    case "remove-table-type": {
      const type = types[step.type];
      if (type) plans.removeTableType(type.id);
      return;
    }
    case "fill-tables":
      await filled(session, step.model, async () => {
        for (let turn = 0; turn < step.turns; turn++) editor.rotate(0);
        const before = editor.snapshot().lastFill;
        editor.fillTables(0);
        if (plans.activePlanId() === null) return;
        await snapshotWhen(editor, ({ lastFill }) => lastFill !== before);
      });
      return;
    case "fill-area":
      await filled(session, step.model, () => dragged(session, step.from, step.to));
      return;
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function span(random: () => number): number {
  return pick(TABLE_SPANS, random) * GRID;
}

function shift(grab: Grab, random: () => number): Ground {
  const along = pick(SHIFTS, random) * GRID;
  const acrossX = grab === "middle" ? random() < 0.5 : grab === "minX" || grab === "maxX";
  return acrossX ? [along, 0] : [0, along];
}

function openGround(tops: ReadonlyArray<TableTop>, random: () => number): Ground {
  for (let attempt = 0; attempt < 8; attempt++) {
    const [x, z] = spot(random);
    const at: Ground = [x + STUD, z + STUD];
    const inside = tops.some(
      ({ surface }) =>
        at[0] >= surface.minX &&
        at[0] <= surface.maxX &&
        at[1] >= surface.minZ &&
        at[1] <= surface.maxZ,
    );
    if (!inside) return at;
  }
  return [0, 0];
}

function typeFrom(random: () => number, taken: ReadonlyArray<TableType>): TableTypeInput {
  return {
    name: `${pick(TYPE_NAMES, random)} ${taken.length + 1}`,
    widthMm: pick(TYPE_SIDES_MM, random),
    depthMm: pick(TYPE_SIDES_MM, random),
    heightMm: pick(HEIGHTS_MM, random),
    owned: below(random, 4),
    color: pick(TYPE_COLORS, random),
  };
}

function typePatch(random: () => number): TypePatch {
  const roll = random();
  if (roll < 0.3) return { owned: below(random, 5) };
  if (roll < 0.5) return { name: `${pick(TYPE_NAMES, random)} ${below(random, 9)}` };
  if (roll < 0.65) return { color: pick(TYPE_COLORS, random) };
  if (roll < 0.8) return { heightMm: pick(HEIGHTS_MM, random) };
  return { widthMm: pick(TYPE_SIDES_MM, random), depthMm: pick(TYPE_SIDES_MM, random) };
}

function markStep(
  plans: IPlanService,
  regions: ReadonlyArray<PlanRegion>,
  random: () => number,
): TableStep | null {
  const markable = regions.flatMap((region, plan): ReadonlyArray<TableStep> => [
    ...endsToMark(plans, region).map((_, end) => ({
      op: "mark-end" as const,
      plan,
      end,
      kind: pick<EndMark | null>(["continues", "dead-end", null], random),
    })),
    ...[true, false].flatMap((isolated) =>
      loopsToMark(plans, region, isolated).map((_, loop) => ({
        op: "mark-loop" as const,
        plan,
        loop,
        isolated,
      })),
    ),
  ]);
  return markable.length > 0 ? pick(markable, random) : null;
}

function planStep(
  plans: IPlanService,
  regions: ReadonlyArray<PlanRegion>,
  random: () => number,
): TableStep {
  const any = below(random, regions.length);
  const roll = random();
  if (roll < 0.22) {
    const field = pick<PlanField>(
      ["name", "roomWidthMm", "roomDepthMm", "maxOverhangMm", "maxReachMm"],
      random,
    );
    const value =
      field === "name"
        ? `${pick(PLAN_NAMES, random)} ${below(random, 9)}`
        : field === "roomWidthMm" || field === "roomDepthMm"
          ? pick(ROOMS_MM, random)[0]
          : pick(LIMITS_MM, random);
    return { op: "set-plan", plan: any, field, value };
  }
  if (roll < 0.28) return { op: "delete-plan", plan: any };
  const marked = markStep(plans, regions, random);
  if (roll < 0.4 && marked !== null) return marked;
  const jointed = regions.flatMap((region, index) =>
    plans.tableJoints(region.id).length > 0 ? [index] : [],
  );
  if (roll < 0.56 && jointed.length > 0) {
    const plan = pick(jointed, random);
    const joints = plans.tableJoints(regions[plan]?.id ?? "");
    const joint = below(random, joints.length);
    return { op: "join-tables", plan, joint, oneTop: !(joints[joint]?.oneTop ?? false) };
  }
  const fixed = regions.flatMap((region, plan) =>
    (["rooms", "obstacles", "aisles"] as const).flatMap((list) =>
      region.footprint[list].length > 0
        ? [{ plan, list, items: region.footprint[list].length }]
        : [],
    ),
  );
  const added = pick<Fixture>(["rooms", "obstacles"], random);
  const room = (regions[any]?.footprint[added].length ?? 0) < MOST_FIXTURES;
  if ((roll < 0.66 && room) || fixed.length === 0) {
    return { op: "add-fixture", plan: any, list: added };
  }
  const { plan, list, items } = pick(fixed, random);
  const item = below(random, items);
  if (roll < 0.84 && list !== "aisles") {
    const rect: MmRect = {
      x: below(random, 8) * MM_PER_GRID * 4,
      z: below(random, 8) * MM_PER_GRID * 4,
      width: (1 + below(random, 6)) * MM_PER_GRID * 4,
      depth: (1 + below(random, 6)) * MM_PER_GRID * 4,
    };
    return { op: "set-fixture", plan, list, item, rect };
  }
  return { op: "remove-fixture", plan, list, item };
}

function tableStep(
  plans: IPlanService,
  regions: ReadonlyArray<PlanRegion>,
  active: PlanRegion,
  random: () => number,
): TableStep | null {
  const followedTops = topsOf(plans, active);
  const roll = random();
  if (roll < 0.4 && followedTops.length > 0) {
    const table = below(random, followedTops.length);
    const grab = pick<Grab>(["middle", "middle", "minX", "maxX", "minZ", "maxZ"], random);
    return { op: "drag-table", table, grab, by: shift(grab, random) };
  }
  const plan = below(random, regions.length);
  const region = regions[plan];
  const tops = region ? topsOf(plans, region) : [];
  if (!region || tops.length === 0) return null;
  const table = below(random, tops.length);
  const tool = random() < 0.5;
  if (roll < 0.58) {
    const field = pick<TableField>(["x", "z", "width", "depth", "heightMm"], random);
    const value =
      field === "heightMm"
        ? pick(HEIGHTS_MM, random)
        : (field === "x" || field === "z" ? below(random, 12) : pick(TABLE_SPANS, random)) *
          MM_PER_GRID;
    return { op: "set-table", plan, table, field, value };
  }
  if (roll < 0.66) {
    return { op: "own-table", plan, table, builder: random() < 0.7 ? below(random, 2) : null };
  }
  if (roll < 0.82) return { op: "turn-table", plan, table, tool };
  return { op: "remove-table", plan, table, tool };
}

function next(session: WalkSession, random: () => number): TableStep | null {
  const plans = plansOf(session);
  const regions = plans.plans();
  const types = plans.tableTypes();
  const active = followed(plans);
  const roll = random();
  if (active === null) {
    if (roll < 0.45 && session.editor.snapshot().placements > 0) return { op: "check-layout" };
    if (roll < 0.6) return { op: "plan-new", at: spot(random, 32), room: pick(ROOMS_MM, random) };
    const from = spot(random);
    return { op: "draw-table", from, to: [from[0] + span(random), from[1] + span(random)] };
  }
  const tops = topsOf(plans, active);
  const tables = regions.reduce((sum, region) => sum + region.footprint.tables.length, 0);
  if (roll < 0.06 && regions.length < MOST_PLANS) {
    return { op: "plan-new", at: spot(random, 32), room: pick(ROOMS_MM, random) };
  }
  if (roll < 0.14 && regions.length > 1) {
    const others = regions.flatMap((region, index) => (region.id === active.id ? [] : [index]));
    return { op: "follow-plan", plan: pick(others, random) };
  }
  if (roll < 0.23 && tables < MOST_TABLES) {
    const beside = tops.length > 0 && random() < 0.4 ? pick(tops, random) : null;
    const from: Ground = beside
      ? [beside.surface.maxX + STUD, beside.surface.minZ + STUD]
      : openGround(tops, random);
    return { op: "draw-table", from, to: [from[0] + span(random), from[1] + span(random)] };
  }
  if (roll < 0.31 && tables < MOST_TABLES) {
    if (types.length > 0 && roll < 0.28) {
      return {
        op: "stamp-table",
        type: below(random, types.length),
        at: openGround(tops, random),
        turned: random() < 0.3,
      };
    }
    return { op: "add-table", plan: below(random, regions.length) };
  }
  if (roll < 0.4) {
    if (types.length === 0 || (roll < 0.34 && types.length < MOST_TYPES)) {
      return { op: "add-table-type", type: typeFrom(random, types) };
    }
    const type = below(random, types.length);
    return roll < 0.375
      ? { op: "set-table-type", type, patch: typePatch(random) }
      : { op: "remove-table-type", type };
  }
  if (roll < 0.44) {
    const from = openGround(tops, random);
    return { op: "draw-aisle", from, to: [from[0] + span(random), from[1] + 2 * GRID] };
  }
  if (roll < 0.66) return planStep(plans, regions, random);
  if (roll < 0.86) return tableStep(plans, regions, active, random);
  const fillers = FILLERS.filter((name) => session.items.has(name));
  if (fillers.length === 0) return null;
  const model = pick(fillers, random);
  if (roll < 0.94 && tops.length > 0) return { op: "fill-tables", model, turns: below(random, 2) };
  const from = spot(random);
  return {
    op: "fill-area",
    model,
    from,
    to: [from[0] + pick([2, 4, 8], random) * GRID, from[1] + pick([2, 4], random) * GRID],
  };
}

const SEAM_RULE = "trackSeam";
const MOVE_HINT_FROM = "; a seam must fall between placements";

function issueShown(issue: PlanIssue): string {
  const message =
    issue.rule === SEAM_RULE ? (issue.message.split(MOVE_HINT_FROM)[0] ?? "") : issue.message;
  return `${issue.severity} ${issue.rule}: ${message}`;
}

function rectText({ minX, minZ, maxX, maxZ }: LduRect): string {
  return `${minX},${minZ} to ${maxX},${maxZ}`;
}

function typeNamed(types: ReadonlyArray<TableType>, typeId: number | undefined): string {
  if (typeId === undefined) return "no type";
  return types.find((type) => type.id === typeId)?.name ?? `missing type ${typeId}`;
}

function planShown(plans: IPlanService, region: PlanRegion) {
  const types = plans.tableTypes();
  const { clearanceMeasured: _measuredOncePerSession, ...contents } = plans.contents(region.id) ?? {
    clearanceMeasured: false,
  };
  const view = plans.regionView(region.id);
  const { footprint } = region;
  const numbered = new Map(view.tables.map((top) => [top.number, rectText(top.surface)]));
  const owners = new Map(footprint.tables.map(({ id, owner }) => [id, owner]));
  const tableAt = (number: number): string => numbered.get(number) ?? `no table ${number}`;
  return {
    name: region.name,
    room: rectText(view.room),
    maxOverhangMm: region.maxOverhangMm,
    maxReachMm: region.maxReachMm,
    tables: view.tables
      .toSorted(byPlace)
      .map(
        (top) =>
          `${top.number} ${top.name} ${rectText(top.surface)} ${top.heightMm} mm ${typeNamed(types, top.typeId)} ${owners.get(top.id) ?? "no owner"}`,
      ),
    rooms: footprint.rooms.map(
      (room) => `${room.name} ${rectText(mmRectInWorld(region, room.rect))}`,
    ),
    obstacles: footprint.obstacles.map(
      (obstacle) =>
        `${obstacle.name} ${obstacle.kind} ${rectText(mmRectInWorld(region, obstacle.rect))}`,
    ),
    aisles: footprint.aisles.map(
      (aisle) => `${aisle.name} ${aisle.side} ${rectText(mmRectInWorld(region, aisle.rect))}`,
    ),
    joints: plans
      .tableJoints(region.id)
      .map(
        (joint) =>
          `${[tableAt(joint.low), tableAt(joint.high)].toSorted().join(" + ")} ${joint.butted ? "butted" : "apart"} ${joint.oneTop ? "one top" : "seam"}`,
      )
      .toSorted(),
    markedEnds: plans
      .markedEnds(region.id)
      .map((mark) => JSON.stringify(mark))
      .toSorted(),
    isolatedLoops: plans
      .isolatedLoops(region.id)
      .map((loop) => sortedJson(loop))
      .toSorted(),
    verdict: planVerdictText(planVerdict(plans, region.id)),
    tally: planTally(plans, region.id),
    inside: plans.insideCount(region.id),
    issueCount: plans.issueCount(region.id),
    issues: plans.issues(region.id).map(issueShown).toSorted(),
    unmeasured: plans.unmeasuredCount(region.id),
    unloaded: plans.unloadedCount(region.id),
    leftOut: plans.leftOutCount(region.id),
    customParts: plans.customParts(region.id),
    joinedRoadCells: plans.joinedRoadCells(region.id),
    seams: plans.seamTally(region.id),
    contents,
    tablesToGet: shortTableTypes(region, types).map(tableShortText),
  };
}

function live(session: WalkSession) {
  const plans = plansOf(session);
  const regions = plans.plans();
  return {
    plans: regions.map((region) => planShown(plans, region)),
    followsOneOfThem: followed(plans) !== null,
    tableTypes: plans.tableTypes(),
    sandbox: plans.sandboxCount(),
    sandboxIssues: plans.sandboxIssues().map(issueShown).toSorted(),
    placementsChecked: plans.placementCount(),
  };
}

const MEASURING_ROUNDS = 50;
const MEASURING_ROUND_MS = 20;

async function settle(session: WalkSession): Promise<void> {
  const plans = plansOf(session);
  const measuring = (): boolean =>
    plans.plans().some((region) => plans.unmeasuredCount(region.id) > 0);
  for (let round = 0; round < MEASURING_ROUNDS && measuring(); round++) {
    await new Promise((resolve) => setTimeout(resolve, MEASURING_ROUND_MS));
  }
  if (process.env["WALK_LAYOUT"] !== "worker") return;
  await plans.settle(() => {
    for (const { id } of plans.plans()) plans.issues(id);
  });
  const waits = (): boolean =>
    plans
      .plans()
      .some((region) =>
        / not made yet| not measured yet/.test(planVerdictText(planVerdict(plans, region.id))),
      );
  for (let round = 0; round < 80 && waits(); round++) {
    await session.frame();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function kept(session: WalkSession) {
  const plans = plansOf(session);
  const active = followed(plans);
  return { followedPlan: active === null ? null : plans.plans().indexOf(active) };
}

export const TABLE_WALK: WalkFamily = {
  name: "tables",
  weight: 3,
  async prepare() {},
  next,
  async apply(session, step) {
    if (!isTableStep(step)) return false;
    await apply(session, step);
    return true;
  },
  live,
  kept,
  settle,
};
