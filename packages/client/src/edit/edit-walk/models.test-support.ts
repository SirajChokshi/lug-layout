import { chosen } from "../editor-choice.test-support.ts";
import {
  STUD,
  below,
  importedItem,
  itemOf,
  modelFile,
  pick,
  settled,
  spot,
  type Ground,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type ModelStep =
  | { readonly op: "place"; readonly model: string; readonly at: Ground; readonly turns: number }
  | { readonly op: "pick"; readonly copies: ReadonlyArray<number> }
  | { readonly op: "click"; readonly at: Ground }
  | { readonly op: "toggle"; readonly at: Ground }
  | { readonly op: "box"; readonly from: Ground; readonly to: Ground }
  | { readonly op: "select-all" }
  | { readonly op: "move"; readonly by: Ground }
  | { readonly op: "move-to"; readonly studs: Ground }
  | { readonly op: "turn"; readonly direction: 1 | -1 }
  | { readonly op: "turn-to"; readonly rot: number }
  | { readonly op: "delete" }
  | { readonly op: "group" }
  | { readonly op: "ungroup" }
  | { readonly op: "name"; readonly name: string }
  | { readonly op: "paste"; readonly at: Ground }
  | { readonly op: "more"; readonly at: Ground }
  | { readonly op: "drag"; readonly from: Ground; readonly to: Ground };

const MODEL_OPS: ReadonlySet<string> = new Set([
  "place",
  "pick",
  "click",
  "toggle",
  "box",
  "select-all",
  "move",
  "move-to",
  "turn",
  "turn-to",
  "delete",
  "group",
  "ungroup",
  "name",
  "paste",
  "more",
  "drag",
]);

function isModelStep(step: WalkStep): step is ModelStep {
  return MODEL_OPS.has(step.op);
}

const MODELS: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]],
  ["my-brick.ldr", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat"]],
  [
    "my-hut.ldr",
    ["1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3020.dat", "1 4 0 -32 0 1 0 0 0 1 0 0 0 1 3001.dat"],
  ],
  ["my-road.ldr", ["1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat"]],
];
const NAMES = ["Depot", "Yard", "Hut 2", ""];
const NUDGES = [-32, -8, -2, -1, 1, 2, 8, 32];

interface Copy {
  readonly x: number;
  readonly z: number;
}

function copies(session: WalkSession) {
  return session.editor
    .placedCopies(new Set(session.items.values()))
    .toSorted((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : a.x - b.x || a.z - b.z));
}

function aimed(session: WalkSession, [x, z]: Ground): void {
  session.backend.aim(x, z);
  session.editor.pointerMove(0, 0);
}

async function apply(session: WalkSession, step: ModelStep): Promise<void> {
  const { editor, backend } = session;
  switch (step.op) {
    case "place":
      await chosen(editor, itemOf(session, step.model));
      for (let turn = 0; turn < step.turns; turn++) editor.rotate(0);
      aimed(session, step.at);
      editor.click(0, 0, 0);
      await settled(editor);
      editor.chooseItem(null);
      return;
    case "pick": {
      const placed = copies(session);
      editor.chooseItem(null);
      editor.selectPlacements(step.copies.flatMap((index) => placed[index]?.key ?? []));
      return;
    }
    case "click":
      editor.chooseItem(null);
      aimed(session, step.at);
      editor.click(0, 0, 0);
      return;
    case "toggle":
      editor.chooseItem(null);
      backend.aim(...step.at);
      editor.toggleSelected(0, 0);
      return;
    case "box": {
      editor.chooseItem(null);
      backend.aim(...step.from);
      const kind = editor.selectDragStart(0, 0, false);
      if (kind === null) return;
      backend.aim(...step.to);
      editor.selectDragMove(0, 0);
      editor.selectDragEnd(0, 0, 0);
      return;
    }
    case "select-all":
      editor.chooseItem(null);
      editor.selectAll();
      return;
    case "move":
      editor.moveSelectionBy(step.by[0], step.by[1], 0);
      return;
    case "move-to":
      editor.moveSelectionTo(step.studs[0], step.studs[1], 0);
      return;
    case "turn":
      editor.rotate(0, step.direction);
      return;
    case "turn-to":
      editor.turnSelectedModelTo(step.rot, 0);
      return;
    case "delete":
      editor.deleteSelection(0);
      return;
    case "group":
      editor.groupSelection(0);
      return;
    case "ungroup":
      editor.ungroupSelection(0);
      return;
    case "name":
      editor.labelSelection({ name: step.name }, 0);
      return;
    case "paste":
      editor.copySelection();
      editor.pasteClipboard();
      aimed(session, step.at);
      editor.click(0, 0, 0);
      await settled(editor);
      editor.chooseItem(null);
      return;
    case "more":
      editor.placeMoreLikeSelection(0);
      aimed(session, step.at);
      editor.click(0, 0, 0);
      await settled(editor);
      editor.chooseItem(null);
      return;
    case "drag": {
      editor.chooseItem(null);
      backend.aim(...step.from);
      const kind = editor.selectDragStart(0, 0, false);
      if (kind === null) return;
      backend.aim(...step.to);
      editor.pointerMove(0, 0);
      editor.selectDragMove(0, 0);
      editor.selectDragEnd(0, 0, 0);
      return;
    }
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function near(copy: Copy, random: () => number): Ground {
  return [
    copy.x + pick([-4, -2, -1, 0, 1, 2, 4], random) * 2 * STUD,
    copy.z + pick([-4, -2, 0, 2, 4], random) * 2 * STUD,
  ];
}

function next(session: WalkSession, random: () => number): ModelStep | null {
  const placed = copies(session);
  const some = placed.length > 0 ? pick(placed, random) : null;
  const selected = session.editor.snapshot().selection !== null;
  const roll = random();
  if (roll < 0.24 || some === null) {
    return {
      op: "place",
      model: pick(MODELS, random)[0],
      at: some !== null && random() < 0.6 ? near(some, random) : spot(random),
      turns: below(random, 4),
    };
  }
  if (roll < 0.36) {
    const count = 1 + below(random, Math.min(4, placed.length));
    const picked = new Set<number>();
    while (picked.size < count) picked.add(below(random, placed.length));
    return { op: "pick", copies: [...picked].toSorted((a, b) => a - b) };
  }
  if (roll < 0.4) return { op: "click", at: random() < 0.8 ? [some.x, some.z] : spot(random) };
  if (roll < 0.44) return { op: "toggle", at: [some.x, some.z] };
  if (roll < 0.47) {
    const from = near(some, random);
    return { op: "box", from, to: [from[0] + 16 * STUD, from[1] + 16 * STUD] };
  }
  if (roll < 0.48) return { op: "select-all" };
  if (!selected) return { op: "pick", copies: [below(random, placed.length)] };
  if (roll < 0.58) {
    return { op: "move", by: [pick(NUDGES, random) * STUD, pick([0, ...NUDGES], random) * STUD] };
  }
  if (roll < 0.61) {
    const [x, z] = spot(random);
    return { op: "move-to", studs: [x / STUD, z / STUD] };
  }
  if (roll < 0.67) return { op: "turn", direction: random() < 0.5 ? 1 : -1 };
  if (roll < 0.69) return { op: "turn-to", rot: below(random, 4) };
  if (roll < 0.76) return { op: "delete" };
  if (roll < 0.83) return { op: "group" };
  if (roll < 0.88) return { op: "ungroup" };
  if (roll < 0.91) return { op: "name", name: pick(NAMES, random) };
  if (roll < 0.95) return { op: "paste", at: spot(random) };
  if (roll < 0.97) return { op: "more", at: spot(random) };
  return { op: "drag", from: [some.x, some.z], to: spot(random) };
}

export const MODEL_WALK: WalkFamily = {
  name: "models",
  weight: 6,
  async prepare(session) {
    for (const [name, lines] of MODELS) await importedItem(session, name, modelFile(name, lines));
  },
  next,
  async apply(session, step) {
    if (!isModelStep(step)) return false;
    await apply(session, step);
    return true;
  },
  live() {
    return null;
  },
};
