import { zeta16ToStuds } from "@brr/math";
import { decodeTrackPosition, type LayerRecordV2 } from "@brr/schema/world";
import { newLayerName, type NewLayerKind } from "../../layers/layer-rows.ts";
import { ANNOTATION_SERVICE, LAYER_SERVICE } from "../../tokens.ts";
import type { SelectKinds, SelectShape } from "../selection-filter.ts";
import {
  STUD,
  below,
  pick,
  settled,
  spot,
  type Ground,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type LayerStep =
  | { readonly op: "layer-new"; readonly kind: NewLayerKind }
  | { readonly op: "layer-name"; readonly layer: number; readonly name: string }
  | { readonly op: "layer-up"; readonly layer: number }
  | { readonly op: "layer-down"; readonly layer: number }
  | { readonly op: "layer-show"; readonly layer: number }
  | { readonly op: "layer-hide"; readonly layer: number }
  | { readonly op: "layer-lock"; readonly layer: number }
  | { readonly op: "layer-unlock"; readonly layer: number }
  | { readonly op: "layer-opacity"; readonly layer: number; readonly percent: number }
  | { readonly op: "layer-add-to"; readonly layer: number }
  | {
      readonly op: "layer-filter";
      readonly kinds: SelectKinds;
      readonly layer: number | null;
      readonly shape: SelectShape;
    }
  | { readonly op: "layer-click"; readonly at: Ground }
  | { readonly op: "layer-shift-click"; readonly at: Ground }
  | { readonly op: "layer-box"; readonly from: Ground; readonly to: Ground }
  | { readonly op: "layer-select-all" };

type GroupStep =
  | {
      readonly op: "group-make";
      readonly copies: ReadonlyArray<number>;
      readonly track: ReadonlyArray<Ground>;
    }
  | { readonly op: "group-split"; readonly copy: number }
  | { readonly op: "group-delete"; readonly copy: number }
  | { readonly op: "group-paste"; readonly copy: number; readonly at: Ground }
  | { readonly op: "group-move"; readonly copy: number; readonly by: Ground };

const LAYER_OPS: ReadonlySet<string> = new Set([
  "layer-new",
  "layer-name",
  "layer-up",
  "layer-down",
  "layer-show",
  "layer-hide",
  "layer-lock",
  "layer-unlock",
  "layer-opacity",
  "layer-add-to",
  "layer-filter",
  "layer-click",
  "layer-shift-click",
  "layer-box",
  "layer-select-all",
]);

const GROUP_OPS: ReadonlySet<string> = new Set([
  "group-make",
  "group-split",
  "group-delete",
  "group-paste",
  "group-move",
]);

const NAMES = ["Scenery", "Track", "Yard", "Town 2", "Parts"];
const OPACITIES = [0, 25, 50, 80, 100];
const KINDS: ReadonlyArray<SelectKinds> = ["everything", "track", "models"];
const SHAPES: ReadonlyArray<SelectShape> = ["box", "side"];
const MOST_LAYERS = 7;
const FEWEST_PARTS_LAYERS = 3;
const BOX_STUDS = 12;
const GROUP_SHARE = 0.3;
const GROUP_NUDGES = [-16, -4, 4, 16];

function isLayerStep(step: WalkStep): step is LayerStep {
  return LAYER_OPS.has(step.op);
}

function isGroupStep(step: WalkStep): step is GroupStep {
  return GROUP_OPS.has(step.op);
}

function layersOf(session: WalkSession) {
  return session.container.get(LAYER_SERVICE);
}

function apply(session: WalkSession, step: LayerStep): void {
  const { editor, backend } = session;
  const layers = layersOf(session);
  const table = layers.table();
  const at = (position: number): LayerRecordV2 | undefined => table.layers[position];
  switch (step.op) {
    case "layer-new":
      layers.create(newLayerName(table, step.kind), step.kind);
      return;
    case "layer-name": {
      const layer = at(step.layer);
      if (layer && step.name.trim() !== "" && step.name !== layer.name) {
        layers.rename(layer.id, step.name);
      }
      return;
    }
    case "layer-up": {
      const layer = at(step.layer);
      if (layer && step.layer < table.layers.length - 1) layers.move(layer.id, step.layer + 1);
      return;
    }
    case "layer-down": {
      const layer = at(step.layer);
      if (layer && step.layer > 0) layers.move(layer.id, step.layer - 1);
      return;
    }
    case "layer-show":
    case "layer-hide": {
      const layer = at(step.layer);
      if (layer && layer.visible === (step.op === "layer-hide")) {
        layers.setVisible(layer.id, !layer.visible);
      }
      return;
    }
    case "layer-lock":
    case "layer-unlock": {
      const layer = at(step.layer);
      if (layer && layer.locked === (step.op === "layer-unlock")) {
        layers.setLocked(layer.id, !layer.locked);
      }
      return;
    }
    case "layer-opacity": {
      const layer = at(step.layer);
      if (layer) layers.setOpacity(layer.id, step.percent);
      return;
    }
    case "layer-add-to": {
      const layer = at(step.layer);
      if (layer?.kind === "parts" && layer.id !== layers.activeLayer()) {
        layers.setActiveLayer(layer.id);
      }
      return;
    }
    case "layer-filter": {
      const layer = step.layer === null ? undefined : at(step.layer);
      editor.setSelectionFilter({
        kinds: step.kinds,
        layer: layer?.kind === "parts" ? layer.id : null,
        shape: step.shape,
      });
      return;
    }
    case "layer-click":
      editor.chooseItem(null);
      backend.aim(...step.at);
      editor.pointerMove(0, 0);
      editor.click(0, 0, 0);
      return;
    case "layer-shift-click":
      editor.chooseItem(null);
      backend.aim(...step.at);
      editor.toggleSelected(0, 0);
      return;
    case "layer-box": {
      editor.chooseItem(null);
      backend.aim(...step.from);
      if (editor.selectDragStart(0, 0, false) === null) return;
      backend.aim(...step.to);
      editor.selectDragMove(0, 0);
      editor.selectDragEnd(0, 0, 0);
      return;
    }
    case "layer-select-all":
      editor.chooseItem(null);
      editor.selectAll();
      return;
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function copies(session: WalkSession) {
  return session.editor
    .placedCopies(new Set(session.items.values()))
    .toSorted((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : a.x - b.x || a.z - b.z));
}

function gathered(
  session: WalkSession,
  wanted: ReadonlyArray<number>,
  track: ReadonlyArray<Ground>,
): void {
  const { editor, backend } = session;
  const placed = copies(session);
  editor.chooseItem(null);
  editor.selectPlacements(wanted.flatMap((index) => placed[index]?.key ?? []));
  for (const at of track) {
    backend.aim(...at);
    editor.toggleSelected(0, 0);
  }
}

async function regroup(session: WalkSession, step: GroupStep): Promise<void> {
  const { editor, backend } = session;
  switch (step.op) {
    case "group-make":
      gathered(session, step.copies, step.track);
      editor.groupSelection(0);
      return;
    case "group-split":
      gathered(session, [step.copy], []);
      editor.ungroupSelection(0);
      return;
    case "group-delete":
      gathered(session, [step.copy], []);
      editor.deleteSelection(0);
      return;
    case "group-paste":
      gathered(session, [step.copy], []);
      editor.copySelection();
      editor.pasteClipboard();
      backend.aim(...step.at);
      editor.pointerMove(0, 0);
      editor.click(0, 0, 0);
      await settled(editor);
      editor.chooseItem(null);
      return;
    case "group-move":
      gathered(session, [step.copy], []);
      editor.moveSelectionBy(step.by[0], step.by[1], 0);
      return;
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function nextGroupStep(session: WalkSession, random: () => number): GroupStep | null {
  const placed = copies(session);
  if (placed.length < 2) return null;
  const { placements, laidTrack } = session.editor.dump();
  const grouped = new Set(
    placements.group.flatMap((group, index) =>
      group === null ? [] : [`${placements.chunkKey[index]} ${placements.slot[index]}`],
    ),
  );
  const inGroups = placed.flatMap(({ key }, index) =>
    grouped.has(`${key.chunkKey} ${key.slot}`) ? [index] : [],
  );
  const roll = random();
  if (inGroups.length > 0 && roll >= 0.45) {
    const copy = pick(inGroups, random);
    if (roll < 0.6) return { op: "group-split", copy };
    if (roll < 0.69) return { op: "group-delete", copy };
    if (roll < 0.87) return { op: "group-paste", copy, at: spot(random) };
    return {
      op: "group-move",
      copy,
      by: [pick(GROUP_NUDGES, random) * STUD, pick(GROUP_NUDGES, random) * STUD],
    };
  }
  const picked = new Set<number>();
  if (inGroups.length > 0 && random() < 0.7) picked.add(pick(inGroups, random));
  const wanted = Math.min(placed.length, picked.size + 1 + below(random, 2));
  while (picked.size < wanted) picked.add(below(random, placed.length));
  const track: Ground[] = [];
  if (laidTrack.length > 0 && random() < 0.4) {
    const studs = zeta16ToStuds(decodeTrackPosition(pick(laidTrack, random).position));
    track.push([Math.round(studs.x * STUD), Math.round(studs.z * STUD)]);
  }
  return { op: "group-make", copies: [...picked].toSorted((a, b) => a - b), track };
}

interface Stood {
  readonly at: Ground;
  readonly layer: number;
}

function stood(session: WalkSession): ReadonlyArray<Stood> {
  const { placements } = session.editor.dump();
  return placements.x.map((x, index) => ({
    at: [x, placements.z[index] ?? 0],
    layer: placements.layer[index] ?? 0,
  }));
}

function next(session: WalkSession, random: () => number): LayerStep | GroupStep | null {
  if (random() < GROUP_SHARE) {
    const step = nextGroupStep(session, random);
    if (step !== null) return step;
  }
  return nextLayerStep(session, random);
}

function nextLayerStep(session: WalkSession, random: () => number): LayerStep | null {
  const layers = layersOf(session);
  const table = layers.table();
  const rows = table.layers.map((layer, position) => ({ layer, position }));
  const parts = rows.filter(({ layer }) => layer.kind === "parts");
  const shut = rows.filter(({ layer }) => !layer.visible || layer.locked);
  const open = parts.filter(({ layer }) => layer.visible && !layer.locked);
  const some = pick(rows, random);
  const roll = random();
  if (parts.length < FEWEST_PARTS_LAYERS && roll < 0.5) return { op: "layer-new", kind: "parts" };
  if (shut.length > 0 && roll < 0.3) {
    const { layer, position } = pick(shut, random);
    return layer.locked && (layer.visible || random() < 0.5)
      ? { op: "layer-unlock", layer: position }
      : { op: "layer-show", layer: position };
  }
  if (layers.activeLayerReason() !== null && open.length > 0 && roll < 0.6) {
    return { op: "layer-add-to", layer: pick(open, random).position };
  }
  if (roll < 0.05 && rows.length < MOST_LAYERS) {
    return { op: "layer-new", kind: random() < 0.6 ? "parts" : "notes" };
  }
  if (roll < 0.13) {
    const names = NAMES.filter((name) => name !== some.layer.name);
    return { op: "layer-name", layer: some.position, name: pick(names, random) };
  }
  if (roll < 0.24 && rows.length > 1) {
    const up = some.position === 0 || (some.position < rows.length - 1 && random() < 0.5);
    return { op: up ? "layer-up" : "layer-down", layer: some.position };
  }
  if (roll < 0.34) {
    const shown = rows.filter(({ layer }) => layer.visible);
    if (shown.length > 0) return { op: "layer-hide", layer: pick(shown, random).position };
  }
  if (roll < 0.44) {
    const unlocked = rows.filter(({ layer }) => !layer.locked);
    if (unlocked.length > 0) return { op: "layer-lock", layer: pick(unlocked, random).position };
  }
  if (roll < 0.5) {
    const percents = OPACITIES.filter((percent) => percent !== some.layer.opacity);
    return { op: "layer-opacity", layer: some.position, percent: pick(percents, random) };
  }
  if (roll < 0.68) {
    const others = (open.length > 0 ? open : parts).filter(
      ({ layer }) => layer.id !== layers.activeLayer(),
    );
    if (others.length > 0) return { op: "layer-add-to", layer: pick(others, random).position };
  }
  if (roll < 0.76) {
    const { selectionFilter } = session.editor.snapshot();
    const filtered =
      selectionFilter.kinds !== "everything" ||
      selectionFilter.layer !== null ||
      selectionFilter.shape !== "box";
    if (filtered && random() < 0.6) {
      return { op: "layer-filter", kinds: "everything", layer: null, shape: "box" };
    }
    return {
      op: "layer-filter",
      kinds: pick(KINDS, random),
      layer: random() < 0.6 ? pick(parts, random).position : null,
      shape: pick(SHAPES, random),
    };
  }
  if (roll < 0.8) return { op: "layer-select-all" };
  const standing = stood(session);
  if (standing.length === 0) return null;
  const shutIds = new Set(shut.map(({ layer }) => layer.id));
  const onShut = standing.filter(({ layer }) => shutIds.has(layer));
  const { at } = pick(onShut.length > 0 && random() < 0.8 ? onShut : standing, random);
  if (roll < 0.9) return { op: "layer-click", at };
  if (roll < 0.95) return { op: "layer-shift-click", at };
  const reach = BOX_STUDS * STUD;
  const from: Ground = [at[0] - below(random, reach), at[1] - below(random, reach)];
  return { op: "layer-box", from, to: [from[0] + 2 * reach, from[1] + 2 * reach] };
}

function live(session: WalkSession) {
  const table = layersOf(session).table();
  const { refs, placements, laidTrack } = session.editor.dump();
  const notes = session.container.get(ANNOTATION_SERVICE).notes();
  const listed = new Set(table.layers.map((layer) => layer.id));
  const models = (on: (layer: number) => boolean): ReadonlyArray<string> =>
    placements.refId
      .flatMap((ref, index) =>
        on(placements.layer[index] ?? 0)
          ? [
              [
                refs[ref],
                placements.x[index],
                placements.z[index],
                placements.yPlates[index],
                placements.rot[index],
              ].join(" "),
            ]
          : [],
      )
      .toSorted();
  const track = (on: (layer: number) => boolean): ReadonlyArray<string> =>
    laidTrack
      .flatMap((piece) =>
        on(piece.layer ?? 0)
          ? [`${piece.ref} ${piece.heading} ${JSON.stringify(piece.position)} ${piece.yPlates}`]
          : [],
      )
      .toSorted();
  const noted = (on: (layer: number) => boolean): ReadonlyArray<string> =>
    notes.flatMap(({ note }) => (on(note.layer) ? [note.kind] : [])).toSorted();
  const unlisted = (layer: number): boolean => !listed.has(layer);
  return {
    bottomToTop: table.layers.map((layer) => {
      const here = (id: number): boolean => id === layer.id;
      return {
        name: layer.name,
        kind: layer.kind,
        visible: layer.visible,
        locked: layer.locked,
        opacity: layer.opacity,
        models: models(here),
        track: track(here),
        notes: noted(here),
      };
    }),
    onNoLayer: { models: models(unlisted), track: track(unlisted), notes: noted(unlisted) },
  };
}

export const LAYER_WALK: WalkFamily = {
  name: "layers",
  weight: 3,
  async prepare() {},
  next,
  async apply(session, step) {
    if (isGroupStep(step)) {
      await regroup(session, step);
      return true;
    }
    if (!isLayerStep(step)) return false;
    apply(session, step);
    return true;
  },
  live,
};
