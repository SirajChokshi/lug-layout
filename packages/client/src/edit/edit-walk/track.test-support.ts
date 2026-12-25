import { TALLEST_TRAIN } from "../../tokens.ts";
import { chosen } from "../editor-choice.test-support.ts";
import type { EditorSnapshot } from "../editor.ts";
import {
  TRACK_BLUEPRINT_GROUP,
  TRACK_PIECE_GROUP,
  TRACK_PIECE_PREFIX,
} from "../track-edit-session.ts";
import type { ExtensionTurn } from "../track-extension.ts";
import type { TrackPathScope } from "../track-path-selection.ts";
import {
  STUD,
  aimed,
  below,
  boxSelected,
  byPlace,
  importedItem,
  modelFile,
  pick,
  pressedAt,
  railSpots,
  settled,
  sortedJson,
  spot,
  type Ground,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type Picked =
  | { readonly kind: "piece" | TrackPathScope; readonly at: Ground }
  | { readonly kind: "box"; readonly from: Ground; readonly to: Ground }
  | { readonly kind: "all" };

interface Chosen {
  readonly picked: Picked;
  readonly also: Ground | null;
}

type Choice =
  | { readonly kind: "shown" }
  | { readonly kind: "cycle"; readonly presses: number }
  | { readonly kind: "select"; readonly index: number };

interface Height {
  readonly raise: number;
  readonly ramp: number;
  readonly piers: boolean;
}

interface Kept {
  readonly keep: boolean;
}

type TrackStep =
  | ({
      readonly op: "lay";
      readonly tool: string;
      readonly from: Ground;
      readonly to: Ground;
    } & Height &
      Kept)
  | {
      readonly op: "lay-dropped";
      readonly tool: string;
      readonly from: Ground;
      readonly to: Ground;
    }
  | {
      readonly op: "hold";
      readonly item: string;
      readonly at: Ground;
      readonly turns: number;
      readonly mirror: boolean;
      readonly connector: number;
      readonly resize: number;
    }
  | ({
      readonly op: "extend";
      readonly tool: string;
      readonly at: Ground;
      readonly nextEnd: number;
      readonly choice: Choice;
      readonly turn: ExtensionTurn | null;
    } & Height &
      Kept)
  | ({
      readonly op: "continue";
      readonly turn: ExtensionTurn | null;
      readonly item: string | null;
    } & Kept)
  | { readonly op: "brush"; readonly brush: string; readonly drawing: string | null }
  | { readonly op: "loop"; readonly tool: string; readonly closure: number; readonly key: boolean }
  | ({ readonly op: "track-select" } & Chosen)
  | ({ readonly op: "track-delete" } & Chosen)
  | ({ readonly op: "track-move"; readonly by: Ground } & Chosen)
  | ({ readonly op: "track-drag"; readonly to: Ground } & Chosen)
  | ({ readonly op: "track-turn"; readonly direction: 1 | -1 } & Chosen)
  | ({ readonly op: "track-paste"; readonly to: Ground } & Chosen)
  | ({ readonly op: "track-more"; readonly to: Ground } & Chosen)
  | ({ readonly op: "track-group" } & Chosen)
  | ({ readonly op: "track-ungroup" } & Chosen)
  | { readonly op: "throw"; readonly at: Ground; readonly scope: "piece" | TrackPathScope }
  | { readonly op: "track-replace"; readonly from: string; readonly to: string }
  | { readonly op: "ramps"; readonly crossing: number }
  | { readonly op: "road"; readonly at: Ground; readonly turns: number };

const TRACK_OPS: ReadonlySet<string> = new Set([
  "lay",
  "lay-dropped",
  "hold",
  "extend",
  "continue",
  "brush",
  "loop",
  "track-select",
  "track-delete",
  "track-move",
  "track-drag",
  "track-turn",
  "track-paste",
  "track-more",
  "track-group",
  "track-ungroup",
  "throw",
  "track-replace",
  "ramps",
  "road",
]);
const ROAD = "my-road.ldr";
const ROAD_LINES = ["1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat"];
const RUNS = [16, 32, 48, 64];
const RAISES = [3, 6, 9, 12];
const TURNS: ReadonlyArray<ExtensionTurn | null> = ["straight", "left", "right", null];
const NUDGES = [-32, -16, -8, -1, 1, 8, 16, 32];
const LOOP_SCAN_FRAMES = 400;
const LEVEL: Height = { raise: 0, ramp: 1, piers: true };

function isTrackStep(step: WalkStep): step is TrackStep {
  return TRACK_OPS.has(step.op);
}

function closuresOf(snapshot: EditorSnapshot) {
  return (snapshot.track?.loops.closures ?? []).toSorted(
    (a, b) =>
      byPlace([a.from.xLdu, a.from.zLdu], [b.from.xLdu, b.from.zLdu]) ||
      byPlace([a.to.xLdu, a.to.zLdu], [b.to.xLdu, b.to.zLdu]),
  );
}

function crossingsOf(snapshot: EditorSnapshot) {
  return (snapshot.track?.crossings ?? [])
    .map((crossing, index) => ({ crossing, index }))
    .toSorted((a, b) =>
      byPlace(
        [a.crossing.frame.minX, a.crossing.frame.minZ],
        [b.crossing.frame.minX, b.crossing.frame.minZ],
      ),
    );
}

function heightSet(session: WalkSession, plates: number): void {
  const now = session.editor.snapshot().track?.height.drawingPlates ?? 0;
  if (plates !== now) session.editor.raiseTrack(plates - now);
}

async function drawing(session: WalkSession, tool: string, at: Height): Promise<void> {
  const { editor } = session;
  editor.chooseItem(null);
  await chosen(editor, tool);
  editor.dropTrackEnd();
  editor.setTrackRampPlates(at.ramp);
  editor.setTrackBuildPiers(at.piers);
  heightSet(session, at.raise);
}

async function drawn(session: WalkSession, keep = false): Promise<void> {
  const { editor } = session;
  await settled(session.editor);
  if (keep) return;
  if (editor.snapshot().mode === "track") {
    editor.dropTrackEnd();
    heightSet(session, LEVEL.raise);
    editor.setTrackRampPlates(LEVEL.ramp);
    editor.setTrackBuildPiers(LEVEL.piers);
  }
  editor.chooseItem(null);
}

function armed(session: WalkSession, at: Ground, turn: ExtensionTurn | null): boolean {
  const { editor } = session;
  aimed(session, at);
  if (!editor.snapshot().track?.extend) editor.extendTrack(turn, 0);
  return editor.snapshot().track?.extend != null;
}

async function scanned(session: WalkSession): Promise<void> {
  for (let frames = 0; frames < LOOP_SCAN_FRAMES; frames++) {
    const loops = session.editor.snapshot().track?.loops;
    if (loops && loops.pairs !== null && loops.checked === loops.pairs) return;
    await session.frame();
  }
}

function selected(session: WalkSession, { picked, also }: Chosen): void {
  const { editor, backend } = session;
  editor.chooseItem(null);
  if (picked.kind === "all") editor.selectAll();
  else if (picked.kind === "box") boxSelected(session, picked.from, picked.to);
  else {
    pressedAt(session, picked.at);
    if (picked.kind !== "piece") editor.selectTrackPath(0, 0, picked.kind);
  }
  if (also !== null) {
    backend.aim(...also);
    editor.toggleSelected(0, 0);
  }
}

async function dropped(session: WalkSession, at: Ground): Promise<void> {
  const { editor } = session;
  pressedAt(session, at);
  await settled(editor);
  editor.chooseItem(null);
}

async function apply(session: WalkSession, step: TrackStep): Promise<void> {
  const { editor, backend } = session;
  switch (step.op) {
    case "lay":
      await drawing(session, step.tool, step);
      aimed(session, step.from);
      if (editor.dragStart(0, 0)) {
        backend.aim(...step.to);
        editor.dragMove(0, 0);
        editor.dragEnd(0, 0, 0);
      }
      await drawn(session, step.keep);
      return;
    case "lay-dropped":
      await drawing(session, step.tool, LEVEL);
      aimed(session, step.from);
      if (editor.dragStart(0, 0)) {
        backend.aim(...step.to);
        editor.dragMove(0, 0);
        editor.dropTrackEnd();
      }
      await drawn(session);
      return;
    case "hold":
      editor.chooseItem(null);
      await chosen(editor, step.item);
      for (let turn = 0; turn < step.turns; turn++) editor.rotate(0);
      if (step.mirror) editor.mirrorPiece();
      for (let press = 0; press < step.connector; press++) editor.cycleConnector();
      for (let press = 0; press < Math.abs(step.resize); press++) {
        editor.cycleTrackChoice(step.resize > 0 ? 1 : -1);
      }
      await dropped(session, step.at);
      return;
    case "extend": {
      await drawing(session, step.tool, step);
      if (armed(session, step.at, step.turn)) {
        for (let press = 0; press < step.nextEnd; press++) editor.cycleConnector();
        const { choice } = step;
        if (choice.kind === "select") editor.selectTrackChoice(choice.index);
        if (choice.kind === "cycle") {
          for (let press = 0; press < Math.abs(choice.presses); press++) {
            editor.cycleTrackChoice(choice.presses > 0 ? 1 : -1);
          }
        }
        editor.extendTrack(step.turn, 0);
      }
      await drawn(session, step.keep);
      return;
    }
    case "continue": {
      const { mode, track } = editor.snapshot();
      if (mode === "track" && track?.extend) {
        if (step.item === null) editor.extendTrack(step.turn, 0);
        else editor.chooseItem(step.item);
      }
      await drawn(session, step.keep);
      return;
    }
    case "brush":
      editor.chooseItem(null);
      if (step.drawing !== null) await chosen(editor, step.drawing);
      editor.chooseTrackBrush(step.brush);
      await settled(editor);
      editor.chooseItem(null);
      return;
    case "loop": {
      await drawing(session, step.tool, LEVEL);
      await scanned(session);
      const closure = closuresOf(editor.snapshot())[step.closure];
      if (closure) {
        editor.previewTrackLoop(closure.key);
        if (step.key) editor.closeTrackLoop(closure.key, 0);
        else {
          editor.previewTrackLoop(null);
          editor.closeTrackLoop(null, 0);
        }
      }
      await drawn(session);
      return;
    }
    case "track-select":
      selected(session, step);
      return;
    case "track-delete":
      selected(session, step);
      editor.deleteSelection(0);
      return;
    case "track-move":
      selected(session, step);
      editor.moveSelectionBy(step.by[0], step.by[1], 0);
      return;
    case "track-drag": {
      selected(session, step);
      if (step.picked.kind === "box" || step.picked.kind === "all") return;
      backend.aim(...step.picked.at);
      if (editor.selectDragStart(0, 0, false) === null) return;
      aimed(session, step.to);
      editor.selectDragMove(0, 0);
      editor.selectDragEnd(0, 0, 0);
      return;
    }
    case "track-turn":
      selected(session, step);
      editor.rotate(0, step.direction);
      return;
    case "track-paste":
      selected(session, step);
      editor.copySelection();
      editor.pasteClipboard();
      await dropped(session, step.to);
      return;
    case "track-more":
      selected(session, step);
      editor.placeMoreLikeSelection(0);
      await dropped(session, step.to);
      return;
    case "track-group":
      selected(session, step);
      editor.groupSelection(0);
      return;
    case "track-ungroup":
      selected(session, step);
      editor.ungroupSelection(0);
      return;
    case "throw":
      selected(session, { picked: { kind: step.scope, at: step.at }, also: null });
      editor.throwSelectedSwitches(0);
      return;
    case "track-replace":
      editor.chooseItem(null);
      editor.replaceCopiesWith(step.from, step.to, 0);
      return;
    case "ramps": {
      const found = crossingsOf(editor.snapshot())[step.crossing];
      if (found) await editor.placeCrossingRamps(found.index, 0);
      return;
    }
    case "road": {
      const road = session.items.get(ROAD);
      if (road === undefined) return;
      editor.chooseItem(null);
      await chosen(editor, road);
      for (let turn = 0; turn < step.turns; turn++) editor.rotate(0);
      await dropped(session, step.at);
      return;
    }
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function height(random: () => number): Height {
  if (random() < 0.75) return LEVEL;
  return { raise: pick(RAISES, random), ramp: pick([1, 2], random), piers: random() < 0.7 };
}

function away(from: Ground, heading: number, random: () => number): Ground {
  const length = pick(RUNS, random) * STUD;
  const aside = random() < 0.4 ? pick([-32, -16, 16, 32], random) * STUD : 0;
  const [alongX, alongZ] = [Math.cos(heading), Math.sin(heading)];
  return [
    Math.round(from[0] + alongX * length - alongZ * aside),
    Math.round(from[1] + alongZ * length + alongX * aside),
  ];
}

function chosenTrack(spots: ReadonlyArray<Ground>, models: ReadonlyArray<Ground>) {
  return (random: () => number): Chosen => {
    const at = pick(spots, random);
    const roll = random();
    const also = models.length > 0 && random() < 0.3 ? pick(models, random) : null;
    if (roll < 0.4) return { picked: { kind: "piece", at }, also };
    if (roll < 0.7) return { picked: { kind: "run", at }, also };
    if (roll < 0.85) return { picked: { kind: "network", at }, also };
    const reach = pick([8, 16, 32], random) * STUD;
    return {
      picked: {
        kind: "box",
        from: [at[0] - reach, at[1] - reach],
        to: [at[0] + reach, at[1] + reach],
      },
      also,
    };
  };
}

function next(session: WalkSession, random: () => number): TrackStep | null {
  const { editor } = session;
  const snapshot = editor.snapshot();
  const { track } = snapshot;
  if (!track) return null;
  const tools = snapshot.trackTools.map((tool) => tool.item);
  const pieces = snapshot.catalog.filter((item) => item.group === TRACK_PIECE_GROUP);
  const blueprints = snapshot.catalog.filter((item) => item.group === TRACK_BLUEPRINT_GROUP);
  const [first] = tools;
  if (first === undefined || pieces.length === 0) return null;
  const tool = random() < 0.7 ? first : pick(tools, random);
  const ends = editor.dump().trackEnds.toSorted((a, b) => a.xLdu - b.xLdu || a.zLdu - b.zLdu);
  const end = ends.length > 0 ? pick(ends, random) : null;
  const spots = railSpots(session);
  const road = session.items.get(ROAD);
  const roads = road === undefined ? [] : editor.placedCopies(new Set([road]));
  const models = editor
    .placedCopies(new Set(session.items.values()))
    .map((copy): Ground => [copy.x, copy.z])
    .toSorted(byPlace);
  const across = (): TrackStep => {
    const crossed = pick(roads, random);
    const reach = pick([24, 32, 48], random) * STUD;
    const along = random() < 0.5;
    return {
      op: "lay",
      tool: first,
      from: along ? [crossed.x - reach, crossed.z] : [crossed.x, crossed.z - reach],
      to: along ? [crossed.x + reach, crossed.z] : [crossed.x, crossed.z + reach],
      ...LEVEL,
      keep: false,
    };
  };
  const lay = (): TrackStep => {
    if (roads.length > 0 && random() < 0.2) return across();
    if (end !== null && random() < 0.45) {
      const from: Ground = [end.xLdu, end.zLdu];
      return {
        op: "lay",
        tool,
        from,
        to: away(from, end.headingRadians, random),
        ...height(random),
        keep: random() < 0.6,
      };
    }
    const from = spot(random, 16);
    const heading = (below(random, 4) * Math.PI) / 2;
    return {
      op: "lay",
      tool,
      from,
      to: away(from, heading, random),
      ...height(random),
      keep: random() < 0.6,
    };
  };
  const hold = (): TrackStep => ({
    op: "hold",
    item:
      random() < 0.25 && blueprints.length > 0
        ? pick(blueprints, random).id
        : pick(pieces, random).id,
    at: end !== null && random() < 0.6 ? [end.xLdu, end.zLdu] : spot(random, 16),
    turns: below(random, 4),
    mirror: random() < 0.3,
    connector: random() < 0.3 ? 1 + below(random, 2) : 0,
    resize: random() < 0.2 ? pick([-1, 1, 2], random) : 0,
  });
  const roll = random();
  if (spots.length === 0) return roll < 0.6 ? lay() : hold();
  if (snapshot.mode === "track" && track.extend?.continuing === true && random() < 0.9) {
    return {
      op: "continue",
      turn: pick(TURNS, random),
      item: random() < 0.4 ? pick(pieces, random).id : null,
      keep: random() < 0.6,
    };
  }
  const crossings = crossingsOf(snapshot);
  const rampless = crossings.flatMap(({ crossing }, rank) =>
    crossing.suggested > 0 ? [rank] : [],
  );
  if (rampless.length > 0 && random() < 0.4)
    return { op: "ramps", crossing: pick(rampless, random) };
  const thrown = (): TrackStep => {
    const lever = pick(
      track.switches.toSorted((a, b) => a.xLdu - b.xLdu || a.zLdu - b.zLdu),
      random,
    );
    return {
      op: "throw",
      at: [lever.xLdu, lever.zLdu],
      scope: random() < 0.7 ? "piece" : pick(["run", "network"], random),
    };
  };
  if (track.switches.length > 0 && random() < 0.06) return thrown();
  if (rampless.length === 0 && roads.length > 0 && random() < 0.04) return across();
  if (ends.length >= 2 && random() < 0.06) {
    return { op: "loop", tool: first, closure: below(random, 5) % 2, key: random() < 0.6 };
  }
  const refs = new Set(editor.dump().laidTrack.map(({ ref }) => `${TRACK_PIECE_PREFIX}${ref}`));
  const swaps = pieces
    .filter((piece) => refs.has(piece.id))
    .flatMap((from) =>
      pieces
        .filter((to) => to.id !== from.id && sortedJson(to.size) === sortedJson(from.size))
        .map((to) => ({ from: from.id, to: to.id })),
    );
  const some = chosenTrack(spots, models);
  const several = (): Chosen => {
    const { picked, also } = some(random);
    if (picked.kind !== "piece" || also !== null) return { picked, also };
    return { picked: { kind: "run", at: picked.at }, also };
  };
  if (roll < 0.12) return lay();
  if (roll < 0.14) {
    const from: Ground = end === null ? spot(random, 16) : [end.xLdu, end.zLdu];
    return { op: "lay-dropped", tool, from, to: away(from, end?.headingRadians ?? 0, random) };
  }
  if (roll < 0.24) return hold();
  if (roll < 0.36) {
    const pickedChoice = random();
    const choice: Choice =
      pickedChoice < 0.6
        ? { kind: "shown" }
        : pickedChoice < 0.8
          ? { kind: "cycle", presses: pick([-2, -1, 1, 2, 3], random) }
          : { kind: "select", index: below(random, 5) };
    return {
      op: "extend",
      tool,
      at: end === null || random() < 0.05 ? spot(random, 16) : [end.xLdu, end.zLdu],
      nextEnd: random() < 0.15 ? 1 + below(random, 3) : 0,
      choice,
      turn: choice.kind === "shown" ? pick(TURNS, random) : null,
      ...height(random),
      keep: random() < 0.6,
    };
  }
  if (roll < 0.38) {
    return {
      op: "brush",
      brush: pick(snapshot.trackBrushes, random).brush,
      drawing: random() < 0.5 ? tool : null,
    };
  }
  if (roll < 0.44) {
    return { op: "loop", tool: first, closure: below(random, 5) % 2, key: random() < 0.6 };
  }
  if (roll < 0.47) return { op: "track-select", ...some(random) };
  if (roll < 0.53) return { op: "track-delete", ...some(random) };
  if (roll < 0.6) {
    return {
      op: "track-move",
      by: [pick(NUDGES, random) * STUD, pick([0, ...NUDGES], random) * STUD],
      ...some(random),
    };
  }
  if (roll < 0.64) {
    const kind = pick(["piece", "run", "network"] as const, random);
    return {
      op: "track-drag",
      to: spot(random),
      picked: { kind, at: pick(spots, random) },
      also: null,
    };
  }
  if (roll < 0.7) return { op: "track-turn", direction: random() < 0.5 ? 1 : -1, ...some(random) };
  if (roll < 0.76) return { op: "track-paste", to: spot(random), ...some(random) };
  if (roll < 0.8) {
    return {
      op: "track-more",
      to: spot(random, 16),
      picked: { kind: "piece", at: pick(spots, random) },
      also: null,
    };
  }
  if (roll < 0.85 || (roll < 0.89 && editor.dump().groups.length === 0)) {
    return { op: "track-group", ...several() };
  }
  if (roll < 0.89) {
    return { op: "track-ungroup", picked: { kind: "all" }, also: null };
  }
  if (roll < 0.92) return track.switches.length === 0 ? hold() : thrown();
  if (roll < 0.94 && swaps.length > 0) return { op: "track-replace", ...pick(swaps, random) };
  if (roll < 0.97 && roads.length > 0) return across();
  return { op: "road", at: spot(random, 16), turns: below(random, 4) };
}

function live(session: WalkSession): unknown {
  const { editor } = session;
  const { track } = editor.snapshot();
  if (!track) return null;
  return {
    pieces: track.pieces,
    modelPieces: track.modelPieces,
    derivedPieces: track.derivedPieces,
    runFramePieces: track.runFramePieces,
    offField: track.offField,
    unanchored: track.unanchored,
    bom: track.bom
      .filter((line) => line.count > 0)
      .map((line) => `${line.piece} ${line.count}`)
      .toSorted(),
    gaps: track.gaps.map((gap) => sortedJson(gap)).toSorted(),
    switches: track.switches
      .map(({ element, lever, xLdu, zLdu }) => `${xLdu} ${zLdu} ${element} ${lever}`)
      .toSorted(),
    unsupported: track.unsupported,
    lowClearance: track.lowClearance ?? 0,
    crossings: track.crossings
      .map((crossing) =>
        sortedJson({
          ...crossing,
          ramps: crossing.ramps.map((ramp) => sortedJson(ramp)).toSorted(),
        }),
      )
      .toSorted(),
    routes: editor
      .trackRoutes()
      .map(({ from, to }) => [sortedJson(from), sortedJson(to)].toSorted().join(" - "))
      .toSorted(),
  };
}

const MEASURING_ROUNDS = 50;
const MEASURING_ROUND_MS = 20;

async function settle({ editor, container }: WalkSession): Promise<void> {
  if (!editor.dump().laidTrack.some((piece) => piece.yPlates > 0)) return;
  const tallest = container.get(TALLEST_TRAIN);
  for (let round = 0; round < MEASURING_ROUNDS && tallest.current() === null; round++) {
    await new Promise((resolve) => setTimeout(resolve, MEASURING_ROUND_MS));
  }
}

export const TRACK_WALK: WalkFamily = {
  name: "track",
  weight: 3,
  async prepare(session) {
    if (!session.items.has(ROAD)) await importedItem(session, ROAD, modelFile(ROAD, ROAD_LINES));
    session.editor.setAllowThirdParty(true);
  },
  next,
  async apply(session, step) {
    if (!isTrackStep(step)) return false;
    await apply(session, step);
    return true;
  },
  live,
  settle,
};
