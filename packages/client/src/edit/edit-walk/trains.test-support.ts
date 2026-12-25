import { readFile } from "node:fs/promises";
import { ZETA16_ORDER } from "@brr/math";
import type { Container } from "inversify";
import { vi } from "vitest";
import { declareOutsideParts } from "../../import/in-thread-importer.test-support.ts";
import type { ITrainPlay } from "../../play/train-play.ts";
import { InThreadSim } from "../../sim/in-thread-sim.test-support.ts";
import { RAIL_YARD, SIM_CLIENT, TRAIN_PLAY } from "../../tokens.ts";
import { trainLabel } from "../../trains/rail-yard.ts";
import { chosen } from "../editor-choice.test-support.ts";
import { NDC_SPAN_LDU } from "../headless-editor.test-support.ts";
import { trackToolId } from "../track-edit-session.ts";
import {
  STUD,
  below,
  importedItem,
  itemOf,
  pick,
  settled,
  spot,
  type Ground,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type Clicks = 1 | 2;
type End = "front" | "rear";

type TrainStep =
  | { readonly op: "train-rails"; readonly from: Ground; readonly to: Ground }
  | {
      readonly op: "train-set";
      readonly vehicle: string;
      readonly at: Ground;
      readonly turned: boolean;
    }
  | { readonly op: "train-select"; readonly at: Ground; readonly clicks: Clicks }
  | {
      readonly op: "train-drag";
      readonly from: Ground;
      readonly to: Ground;
      readonly turned: boolean;
      readonly release: "drop" | "escape";
    }
  | { readonly op: "train-turn"; readonly at: Ground; readonly clicks: Clicks }
  | { readonly op: "train-shift"; readonly at: Ground; readonly toward: End }
  | { readonly op: "train-uncouple"; readonly at: Ground; readonly side: End }
  | { readonly op: "train-delete"; readonly at: Ground; readonly clicks: Clicks }
  | { readonly op: "train-rename"; readonly listed: number; readonly name: string }
  | { readonly op: "train-remove"; readonly listed: number }
  | {
      readonly op: "train-box";
      readonly from: Ground;
      readonly to: Ground;
      readonly act: "move" | "turn" | "delete";
      readonly by: Ground;
    }
  | { readonly op: "train-play"; readonly ticks: number; readonly speed: number };

const TRAIN_OPS: ReadonlySet<string> = new Set([
  "train-rails",
  "train-set",
  "train-select",
  "train-drag",
  "train-turn",
  "train-shift",
  "train-uncouple",
  "train-delete",
  "train-rename",
  "train-remove",
  "train-box",
  "train-play",
]);

function isTrainStep(step: WalkStep): step is TrainStep {
  return TRAIN_OPS.has(step.op);
}

const TRACK_TOOL = trackToolId("ldraw:74746");
const LOCOMOTIVE = "omr:10133-1";
const CABOOSE = "omr:10014-1";
const WAGONS_FILE = "my-container-and-tank-wagons.ldr";
const WAGONS_ROOF = "ldraw:3048a";
const WAGONS = new URL(`../../../../import/test-data/${WAGONS_FILE}`, import.meta.url);
const VEHICLES = [LOCOMOTIVE, CABOOSE, WAGONS_FILE];
const NAMES = ["Night mail", "Yard shunter", "Freight 7", ""];
const YARD_Z = 160 * STUD;
const YARD_HALF_STRAIGHT = 80 * STUD;
const YARD_REACH = 20 * STUD;
const YARD_MARGIN = 40 * STUD;
const YARD_DEPTH = 120 * STUD;
const COUPLING_REACHES = [-30, -20, -10, 10, 20, 30];
const NUDGES = [-32, -16, 16, 32];
const SPEEDS = [-300, -120, 120, 300];
const DRAG_STEPS = 8;

interface PlayRoom {
  readonly play: ITrainPlay;
  readonly sim: InThreadSim;
}

const PLAY_ROOMS = new WeakMap<Container, PlayRoom>();

function playRoom(session: WalkSession): PlayRoom {
  const known = PLAY_ROOMS.get(session.container);
  if (known) return known;
  const sim = new InThreadSim();
  session.container.rebind(SIM_CLIENT).toConstantValue(sim);
  const room = { play: session.container.get(TRAIN_PLAY), sim };
  PLAY_ROOMS.set(session.container, room);
  return room;
}

function vehicleOf(session: WalkSession, vehicle: string): string {
  return vehicle === WAGONS_FILE ? itemOf(session, vehicle) : vehicle;
}

function aimed(session: WalkSession, [x, z]: Ground): void {
  session.backend.aim(x, z);
  session.editor.pointerMove(0, 0);
}

function clicked(session: WalkSession, at: Ground, clicks: Clicks): string | null {
  const { editor, backend } = session;
  editor.chooseItem(null);
  backend.aim(...at);
  for (let click = 0; click < clicks; click++) editor.click(0, 0, 0);
  return editor.snapshot().selection?.primary.kind ?? null;
}

function dragged(session: WalkSession, from: Ground, to: Ground): void {
  const { editor, backend } = session;
  backend.aim(...from);
  editor.pointerMove(0, 0);
  if (!editor.dragStart(0, 0)) return;
  for (let step = 1; step <= DRAG_STEPS; step++) {
    const t = step / DRAG_STEPS;
    backend.aim(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

async function played(session: WalkSession, ticks: number, speed: number): Promise<void> {
  const { play, sim } = playRoom(session);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
    frames.push(frame);
    return 1;
  });
  try {
    await play.start();
    if (play.snapshot().status === "running") {
      for (let train = 0; train < play.snapshot().trains.length; train++) {
        play.chooseDriven(train);
        play.drive(train % 2 === 0 ? speed : -speed);
      }
      sim.advance(ticks);
      for (const frame of frames.splice(0)) frame(performance.now());
    }
    play.stop();
  } finally {
    vi.stubGlobal("requestAnimationFrame", () => 1);
  }
}

async function apply(session: WalkSession, step: TrainStep): Promise<void> {
  const { editor, backend } = session;
  switch (step.op) {
    case "train-rails":
      await chosen(editor, TRACK_TOOL);
      dragged(session, step.from, step.to);
      editor.chooseItem(null);
      return;
    case "train-set":
      await chosen(editor, vehicleOf(session, step.vehicle));
      if (step.turned) editor.rotate(0, 1);
      aimed(session, step.at);
      editor.click(0, 0, 0);
      await settled(editor);
      editor.chooseItem(null);
      return;
    case "train-select":
      clicked(session, step.at, step.clicks);
      return;
    case "train-drag": {
      if (clicked(session, step.from, 1) !== "train") return;
      backend.aim(...step.from);
      if (editor.selectDragStart(0, 0, false) === null) return;
      backend.aim(...step.to);
      editor.selectDragMove(0, 0);
      if (step.turned) editor.rotate(0);
      if (step.release === "escape") editor.cancelGesture();
      editor.selectDragEnd(0, 0, 0);
      return;
    }
    case "train-turn": {
      const kind = clicked(session, step.at, step.clicks);
      if (kind === "train" || kind === "vehicle") editor.rotate(0);
      return;
    }
    case "train-shift":
      if (clicked(session, step.at, 2) === "vehicle") editor.moveSelectedVehicle(step.toward, 0);
      return;
    case "train-uncouple":
      if (clicked(session, step.at, 2) === "vehicle") editor.uncoupleSelectedVehicle(step.side, 0);
      return;
    case "train-delete": {
      const kind = clicked(session, step.at, step.clicks);
      if (kind === "train" || kind === "vehicle") editor.deleteSelection(0);
      return;
    }
    case "train-rename":
      if (editor.snapshot().trains[step.listed]?.renamable) {
        editor.renameTrain(step.listed, step.name, 0);
      }
      return;
    case "train-remove":
      if (editor.snapshot().trains[step.listed]?.onRails === false) {
        editor.removeTrain(step.listed, 0);
      }
      return;
    case "train-box": {
      const centre: Ground = [(step.from[0] + step.to[0]) / 2, (step.from[1] + step.to[1]) / 2];
      const corner = ([x, z]: Ground): Ground => [
        (x - centre[0]) / NDC_SPAN_LDU,
        (centre[1] - z) / NDC_SPAN_LDU,
      ];
      editor.chooseItem(null);
      backend.aim(...centre);
      if (editor.selectDragStart(...corner(step.from), false) !== "box") {
        editor.cancelGesture();
        editor.selectDragEnd(...corner(step.from), 0);
        return;
      }
      editor.selectDragMove(...corner(step.to));
      editor.selectDragEnd(...corner(step.to), 0);
      if (step.act === "move") editor.moveSelectionBy(step.by[0], step.by[1], 0);
      if (step.act === "turn") editor.rotate(0, 1);
      if (step.act === "delete") editor.deleteSelection(0);
      return;
    }
    case "train-play":
      await played(session, step.ticks, step.speed);
      return;
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

interface Standing {
  readonly at: Ground;
  readonly yaw: number;
}

function standing(session: WalkSession): ReadonlyArray<Standing> {
  return [...session.backend.vehicles.values()]
    .map(([x = 0, , z = 0, yaw = 0]) => ({ at: [Math.round(x), Math.round(z)] as const, yaw }))
    .toSorted((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.yaw - b.yaw);
}

function railSpots(session: WalkSession): ReadonlyArray<Ground> {
  return session.editor
    .trackRoutes()
    .map(
      ({ from, to }) =>
        [Math.round((from.xLdu + to.xLdu) / 2), Math.round((from.zLdu + to.zLdu) / 2)] as const,
    )
    .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function inYard([, z]: Ground): boolean {
  return z >= YARD_Z - YARD_REACH;
}

function yardRails(session: WalkSession): TrainStep | null {
  const ends = session.editor.dump().trackEnds.filter((end) => inYard([end.xLdu, end.zLdu]));
  const east = ends.find((end) => end.heading === 0);
  const west = ends.find((end) => end.heading === ZETA16_ORDER / 2);
  if (east && west) {
    return {
      op: "train-rails",
      from: [Math.round(east.xLdu / STUD) * STUD, Math.round(east.zLdu / STUD) * STUD],
      to: [Math.round(west.xLdu / STUD) * STUD, Math.round(west.zLdu / STUD) * STUD],
    };
  }
  if (railSpots(session).some(inYard)) return null;
  return {
    op: "train-rails",
    from: [-YARD_HALF_STRAIGHT, YARD_Z],
    to: [YARD_HALF_STRAIGHT, YARD_Z],
  };
}

function beside({ at, yaw }: Standing, random: () => number): Ground {
  const reach = pick(COUPLING_REACHES, random) * STUD;
  return [Math.round(at[0] + Math.cos(yaw) * reach), Math.round(at[1] + Math.sin(yaw) * reach)];
}

interface Coupled {
  readonly at: Ground;
  readonly place: number;
  readonly count: number;
}

function coupledVehicles(session: WalkSession): ReadonlyArray<Coupled> {
  const yard = session.container.get(RAIL_YARD);
  return yard.trains().flatMap(({ handle, members }) =>
    members.length < 2
      ? []
      : members.flatMap((_, place) => {
          const box = yard.memberBox(handle, place);
          if (!box) return [];
          const at: Ground = [
            Math.round((box.minX + box.maxX) / 2),
            Math.round((box.minZ + box.maxZ) / 2),
          ];
          return [{ at, place, count: members.length }];
        }),
  );
}

function endToward({ place, count }: Coupled, random: () => number): End {
  if (random() < 0.15) return random() < 0.5 ? "front" : "rear";
  if (place === 0) return "rear";
  if (place === count - 1) return "front";
  return random() < 0.5 ? "front" : "rear";
}

function next(session: WalkSession, random: () => number): TrainStep | null {
  const { trains } = session.editor.snapshot();
  const rails = yardRails(session);
  const spots = railSpots(session);
  if (rails !== null && (spots.length === 0 || random() < 0.5)) return rails;
  if (spots.length === 0) return null;
  const yard = spots.filter(inYard);
  const onRails = (): Ground =>
    yard.length > 0 && random() < 0.7 ? pick(yard, random) : pick(spots, random);
  const stood = standing(session);
  const some = stood.length > 0 ? pick(stood, random) : null;
  const coupled = coupledVehicles(session);
  const roll = random();
  const offRails = trains.findIndex((train) => !train.onRails);
  if (offRails >= 0 && roll < 0.3) return { op: "train-remove", listed: offRails };
  if (some === null || roll < 0.2) {
    const where = random();
    return {
      op: "train-set",
      vehicle: pick(VEHICLES, random),
      at:
        where < 0.5
          ? beside(some ?? { at: onRails(), yaw: 0 }, random)
          : where < 0.92
            ? onRails()
            : spot(random),
      turned: random() < 0.3,
    };
  }
  const clicks: Clicks = random() < 0.5 ? 1 : 2;
  if (roll < 0.24) return { op: "train-select", at: some.at, clicks };
  if (roll < 0.36) {
    return {
      op: "train-drag",
      from: some.at,
      to: onRails(),
      turned: random() < 0.3,
      release: random() < 0.9 ? "drop" : "escape",
    };
  }
  if (roll < 0.44) return { op: "train-turn", at: some.at, clicks };
  if (roll < 0.66) {
    if (coupled.length === 0) {
      return {
        op: "train-set",
        vehicle: pick(VEHICLES, random),
        at: beside(some, random),
        turned: random() < 0.3,
      };
    }
    const vehicle = pick(coupled, random);
    const end = endToward(vehicle, random);
    if (roll < 0.5) return { op: "train-turn", at: vehicle.at, clicks: 2 };
    return roll < 0.58
      ? { op: "train-shift", at: vehicle.at, toward: end }
      : { op: "train-uncouple", at: vehicle.at, side: end };
  }
  if (roll < 0.73) return { op: "train-delete", at: some.at, clicks };
  if (roll < 0.8 && trains.length > 0) {
    return { op: "train-rename", listed: below(random, trains.length), name: pick(NAMES, random) };
  }
  if (roll < 0.92) {
    const whole = random() < 0.6;
    const act = pick(["move", "move", "turn", "delete"] as const, random);
    const by: Ground = [pick(NUDGES, random) * STUD, pick([0, ...NUDGES], random) * STUD];
    return whole
      ? {
          op: "train-box",
          from: [-YARD_HALF_STRAIGHT - YARD_MARGIN - YARD_REACH, YARD_Z - YARD_REACH],
          to: [YARD_HALF_STRAIGHT + YARD_MARGIN + YARD_REACH, YARD_Z + YARD_DEPTH - YARD_REACH],
          act,
          by,
        }
      : {
          op: "train-box",
          from: [some.at[0] - YARD_REACH, some.at[1] - YARD_REACH],
          to: [some.at[0] + YARD_REACH, some.at[1] + YARD_REACH],
          act,
          by,
        };
  }
  return { op: "train-play", ticks: 1 + below(random, 90), speed: pick(SPEEDS, random) };
}

function live(session: WalkSession) {
  const { trains, notRunning } = session.editor.snapshot();
  return {
    listed: trains.map(({ label, named, renamable, onRails, models }) => ({
      label,
      named,
      renamable,
      onRails,
      models,
    })),
    wontRun: notRunning
      .map(({ item, label, placed, reason }) => `${item} ${label} x${placed}: ${reason}`)
      .toSorted(),
    standing: session.container
      .get(RAIL_YARD)
      .trains()
      .map(({ members }) => ({
        label: trainLabel(members),
        vehicles: members.map(
          ({ model, reversed }) => `${model.label} ${reversed ? "facing back" : "facing ahead"}`,
        ),
      })),
  };
}

export const TRAIN_WALK: WalkFamily = {
  name: "trains",
  weight: 3,
  async prepare(session) {
    declareOutsideParts(WAGONS_FILE, [WAGONS_ROOF]);
    await importedItem(session, WAGONS_FILE, await readFile(WAGONS));
  },
  next,
  async apply(session, step) {
    if (!isTrainStep(step)) return false;
    await apply(session, step);
    return true;
  },
  live,
};
