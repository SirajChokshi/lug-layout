import { appendFileSync } from "node:fs";
import type { CommandId } from "../../commands/editor-commands.ts";
import { INPUT_CONTROLLER, LAYER_SERVICE } from "../../tokens.ts";
import type { PointerInput } from "../../input/input-controller.ts";
import { chosen } from "../editor-choice.test-support.ts";
import {
  STUD,
  aimed,
  below,
  copies,
  onScreen,
  pick,
  pressedAt,
  railSpots,
  settled,
  spot,
  traced,
  type Ground,
  type StepNature,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";
import { playRoom } from "./trains.test-support.ts";

type Start =
  | { readonly how: "copies"; readonly copies: ReadonlyArray<number> }
  | { readonly how: "rail"; readonly at: Ground; readonly scope: "run" | "network" }
  | { readonly how: "all" }
  | { readonly how: "hold"; readonly item: string; readonly at: Ground }
  | { readonly how: "track"; readonly item: string; readonly at: Ground };

type Act =
  | { readonly key: CommandId }
  | { readonly aim: Ground }
  | { readonly double: Ground }
  | { readonly shift: Ground }
  | { readonly click: Ground }
  | { readonly panel: "layer"; readonly layer: number }
  | { readonly panel: "name"; readonly name: string }
  | { readonly panel: "train-name"; readonly name: string }
  | { readonly panel: "layer-new" | "layer-show" | "layer-remove"; readonly layer: number }
  | { readonly panel: "checks"; readonly copy: number }
  | { readonly panel: "ramp"; readonly plates: number }
  | { readonly panel: "piers"; readonly on: boolean };

interface RushStep {
  readonly op: "rush";
  readonly start: Start;
  readonly acts: ReadonlyArray<Act>;
}

const PLACED_KEYS: ReadonlyArray<CommandId> = [
  "rotate", "rotate-back", "delete", "group", "ungroup", "undo", "undo", "redo",
  "nudge-left", "nudge-right", "nudge-forward", "nudge-back", "select-next", "select-previous",
  "select-all", "copy", "paste", "duplicate", "cancel", "flip-switch", "throw-switch", "select-tool",
];
const HELD_KEYS: ReadonlyArray<CommandId> = [
  "rotate", "rotate-back", "undo", "redo", "cancel", "toggle-placement-mode", "cycle-fill-grid",
  "cursor-left", "cursor-right", "cursor-forward", "cursor-back-far", "cursor-commit", "cursor-commit",
  "toggle-joins", "draw-track", "select-tool",
];
const TRACK_KEYS: ReadonlyArray<CommandId> = [
  "extend-straight", "extend-left", "extend-right", "extend-preview", "extend-straight", "extend-left",
  "next-connector", "next-track-choice", "previous-track-choice", "close-track-loop", "raise-track",
  "lower-track", "raise-track-brick", "down-to-table", "toggle-smart-track", "undo", "redo", "rotate",
  "flip-switch", "cancel", "cursor-left", "cursor-forward", "cursor-commit", "select-tool", "draw-track",
];
const NAMES = ["Rush", "Depot 9", ""];
const SHOWN_JOINS = true;
const CLICKS = process.env["RUSH_CLICKS"] === "1";

function isRush(step: WalkStep): step is RushStep {
  return step.op === "rush";
}

async function started(session: WalkSession, start: Start): Promise<void> {
  const { editor } = session;
  editor.chooseItem(null);
  switch (start.how) {
    case "copies": {
      const placed = copies(session);
      editor.selectPlacements(start.copies.flatMap((index) => placed[index]?.key ?? []));
      break;
    }
    case "rail":
      aimed(session, start.at);
      editor.selectTrackPath(...onScreen(start.at), start.scope);
      break;
    case "all":
      editor.selectAll();
      break;
    case "hold":
      await chosen(editor, start.item);
      aimed(session, start.at);
      break;
    case "track":
      await chosen(editor, start.item);
      aimed(session, start.at);
      break;
    default: {
      const unhandled: never = start;
      throw new Error(`unhandled start ${JSON.stringify(unhandled)}`);
    }
  }
  await settled(editor);
}

const ORDERED_ONLY = process.env["RUSH_LAYERS"] !== "1";

function pointerAt(at: Ground, shiftKey: boolean): PointerInput {
  const [ndcX, ndcY] = onScreen(at);
  return {
    pointerId: 1, touch: false, button: 0, clientX: 320, clientY: 240, ndcX, ndcY, shiftKey,
    ctrlKey: false, metaKey: false, altKey: false, timeStampMs: 0,
    view: { left: 0, top: 0, right: 640, bottom: 480 },
  };
}

function acted(session: WalkSession, act: Act): void {
  const { editor, container } = session;
  if ("key" in act) {
    playRoom(session);
    return container.get(INPUT_CONTROLLER).run(act.key, 0);
  }
  if ("aim" in act) return aimed(session, act.aim);
  if ("double" in act) {
    aimed(session, act.double);
    playRoom(session);
    container.get(INPUT_CONTROLLER).doubleClick(pointerAt(act.double, false));
    return;
  }
  if ("shift" in act) {
    aimed(session, act.shift);
    playRoom(session);
    const input = container.get(INPUT_CONTROLLER);
    input.pointerDown(pointerAt(act.shift, true));
    input.pointerUp(pointerAt(act.shift, true), false);
    return;
  }
  if ("click" in act) return pressedAt(session, act.click);
  const layers = container.get(LAYER_SERVICE);
  switch (act.panel) {
    case "layer": {
      const layer = layers.table().layers.filter(({ kind }) => kind === "parts")[act.layer];
      if (layer) editor.moveSelectionToLayer(layer.id, 0);
      return;
    }
    case "name":
      editor.labelSelection({ name: act.name }, 0);
      return;
    case "train-name":
      editor.renameSelectedTrain(act.name, 0);
      return;
    case "layer-new":
      if (ORDERED_ONLY) return;
      layers.create(`Rush ${layers.table().layers.length}`, "parts");
      return;
    case "layer-show": {
      const layer = layers.table().layers[act.layer];
      if (ORDERED_ONLY) return;
      if (layer) layers.setVisible(layer.id, !layer.visible);
      return;
    }
    case "layer-remove": {
      const layer = layers.table().layers[act.layer];
      if (ORDERED_ONLY) return;
      if (layer) editor.removeLayer(layer.id);
      return;
    }
    case "checks": {
      const key = copies(session)[act.copy]?.key;
      if (key) editor.inOrder(() => editor.selectPlacements([key]));
      return;
    }
    case "ramp":
      editor.setTrackRampPlates(act.plates);
      return;
    case "piers":
      editor.setTrackBuildPiers(act.on);
      return;
    default: {
      const unhandled: never = act;
      throw new Error(`unhandled act ${JSON.stringify(unhandled)}`);
    }
  }
}

function next(session: WalkSession, random: () => number): RushStep | null {
  const placed = copies(session);
  const rails = railSpots(session);
  const snapshot = session.editor.snapshot();
  const roll = random();
  let start: Start;
  let keys = PLACED_KEYS;
  const near = (): Ground => {
    const some = placed.length > 0 && random() < 0.5 ? pick(placed, random) : null;
    if (some) return [some.x + pick([-40, 0, 40, 80], random), some.z + pick([-40, 0, 40], random)];
    return rails.length > 0 && random() < 0.7 ? pick(rails, random) : spot(random);
  };
  if (roll < 0.35 && placed.length > 0) {
    const count = 1 + below(random, Math.min(3, placed.length));
    const picked = new Set<number>();
    while (picked.size < count) picked.add(below(random, placed.length));
    start = { how: "copies", copies: [...picked].toSorted((a, b) => a - b) };
  } else if (roll < 0.5 && rails.length > 0) {
    start = { how: "rail", at: pick(rails, random), scope: random() < 0.7 ? "run" : "network" };
  } else if (roll < 0.53) start = { how: "all" };
  else if (roll < 0.7 && session.items.size > 0) {
    keys = HELD_KEYS;
    start = { how: "hold", item: pick([...session.items.values()], random), at: near() };
  } else {
    const tools = snapshot.trackTools.map(({ item }) => item);
    if (tools.length === 0) return null;
    keys = TRACK_KEYS;
    start = { how: "track", item: tools[0] ?? "", at: near() };
  }
  const acts: Act[] = [];
  const count = 2 + below(random, 5);
  for (let i = 0; i < count; i++) {
    const kind = random();
    if (kind < 0.68) acts.push({ key: pick(keys, random) });
    else if (kind < 0.76) acts.push({ aim: near() });
    else if (kind < 0.8 && keys === PLACED_KEYS) acts.push({ double: near() });
    else if (kind < 0.83 && keys === PLACED_KEYS) acts.push({ shift: near() });
    else if (kind < 0.86 && CLICKS) acts.push({ click: near() });
    else {
      acts.push(
        pick<Act>(
          keys === TRACK_KEYS
            ? [
                { panel: "ramp", plates: pick([1, 2], random) },
                { panel: "piers", on: random() < 0.5 },
                { panel: "layer-show", layer: below(random, 4) },
              ]
            : [
                { panel: "layer", layer: below(random, 4) },
                { panel: "layer", layer: below(random, 3) },
                { panel: "name", name: pick(NAMES, random) },
                { panel: "train-name", name: pick(NAMES, random) },
                { panel: "layer-new", layer: 0 },
                { panel: "layer-show", layer: below(random, 4) },
                { panel: "layer-remove", layer: 1 + below(random, 3) },
                { panel: "checks", copy: below(random, Math.max(1, placed.length)) },
              ],
          random,
        ),
      );
    }
  }
  return { op: "rush", start, acts };
}

const NATURE: StepNature = { opensWorld: "changed", changesLibrary: true };

export const RUSH_WALK: WalkFamily = {
  name: "rush",
  weight: 9,
  async prepare() {},
  next,
  async apply(session, step) {
    if (!isRush(step)) return false;
    const { editor } = session;
    await started(session, step.start);
    const said = (what: string) => {
      const file = process.env["RUSH_LOG"];
      if (!file) return;
      const now = editor.snapshot();
      appendFileSync(file, `${what} mode ${now.mode} gesture ${JSON.stringify(now.gesture)?.slice(0, 200)} placed ${now.placements} undo ${now.history.undoDepth} ${JSON.stringify(now.history.undo)} redo ${now.history.redoDepth} waits ${editor.layoutWaiting()} box ${JSON.stringify(now.selection?.box)}\n`);
    };
    said("start");
    for (const act of step.acts) {
      acted(session, act);
      said(JSON.stringify(act));
    }
    await settled(editor);
    said("settled");
    traced(session, step);
    editor.releaseKeyboard();
    said("released");
    editor.chooseItem(null);
    said("chosen");
    editor.setPlacementMode("assist");
    said("assist");
    if (editor.snapshot().showJoins !== SHOWN_JOINS) editor.setShowJoins(SHOWN_JOINS);
    const { layers } = session.container.get(LAYER_SERVICE).table();
    for (const layer of layers) {
      if (!layer.visible) session.container.get(LAYER_SERVICE).setVisible(layer.id, true);
    }
    said("cleaned");
    return true;
  },
  live() {
    return null;
  },
  nature(step) {
    return isRush(step) ? NATURE : null;
  },
};
export { STUD };
