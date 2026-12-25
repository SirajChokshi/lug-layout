import { rulerSpan, zoneContains, type NoteBody } from "@brr/domain";
import type { NoteRecordV2 } from "@brr/schema/world";
import { EVENT_FIELDS, eventDraft, type EventDraft } from "../../event/event-details.ts";
import type { SelectedNoteView } from "../../notes/note-edit-session.ts";
import {
  ANNOTATION_SERVICE,
  CONTRIBUTOR_ROSTER,
  EVENT_DETAILS,
  NOTE_EDIT_SESSION,
} from "../../tokens.ts";
import {
  STUD,
  below,
  pick,
  sortedJson,
  spot,
  type Ground,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type NoteKind = NoteRecordV2["kind"];
type ModelAct = "delete" | "move" | "turn" | "group" | "ungroup";

type PanelChange =
  | { readonly set: "text"; readonly text: string }
  | { readonly set: "name"; readonly name: string }
  | { readonly set: "color"; readonly color: string }
  | { readonly set: "height"; readonly studs: number }
  | { readonly set: "rot"; readonly rot: number }
  | { readonly set: "owner"; readonly builder: number | null }
  | { readonly set: "title"; readonly title: string }
  | { readonly set: "row"; readonly row: number; readonly label: string; readonly color: string }
  | { readonly set: "add-row" }
  | { readonly set: "remove-row"; readonly row: number }
  | { readonly set: "zone-colours" };

type NoteStep =
  | { readonly op: "note-ruler"; readonly from: Ground; readonly to: Ground }
  | { readonly op: "note-label"; readonly at: Ground }
  | { readonly op: "note-zone"; readonly from: Ground; readonly to: Ground }
  | { readonly op: "note-polygon"; readonly corners: ReadonlyArray<Ground> }
  | { readonly op: "note-legend"; readonly at: Ground }
  | {
      readonly op: "note-edit";
      readonly kind: NoteKind;
      readonly at: Ground;
      readonly change: PanelChange;
    }
  | {
      readonly op: "note-drag";
      readonly kind: "zone" | "text" | "legend";
      readonly from: Ground;
      readonly to: Ground;
    }
  | {
      readonly op: "note-reshape";
      readonly kind: "zone" | "ruler";
      readonly at: Ground;
      readonly grab: Ground;
      readonly to: Ground;
    }
  | { readonly op: "note-turn"; readonly at: Ground; readonly direction: 1 | -1 }
  | { readonly op: "note-delete"; readonly kind: NoteKind; readonly at: Ground }
  | {
      readonly op: "ruled-model";
      readonly at: Ground;
      readonly beside: Ground | null;
      readonly act: ModelAct;
      readonly by: Ground;
    }
  | {
      readonly op: "own";
      readonly copies: ReadonlyArray<number>;
      readonly builder: number | null;
      readonly name: string | null;
    }
  | { readonly op: "own-new"; readonly copies: ReadonlyArray<number>; readonly builder: string }
  | {
      readonly op: "builder";
      readonly builder: number | null;
      readonly name: string | null;
      readonly color: string | null;
    }
  | { readonly op: "event-details"; readonly draft: EventDraft }
  | { readonly op: "dismiss-notes" };

const OFF_THE_RECORD_OPS: ReadonlySet<string> = new Set(["builder", "own-new"]);
const NOTE_OPS: ReadonlySet<string> = new Set([
  "note-ruler",
  "note-label",
  "note-zone",
  "note-polygon",
  "note-legend",
  "note-edit",
  "note-drag",
  "note-reshape",
  "note-turn",
  "note-delete",
  "ruled-model",
  "own",
  "event-details",
  "dismiss-notes",
  ...OFF_THE_RECORD_OPS,
]);

function isNoteStep(step: WalkStep): step is NoteStep {
  return NOTE_OPS.has(step.op);
}

const COLOURS = ["#c62828", "#1565c0", "#2e7d32", "#f9a825", "#16222c"];
const TEXTS = ["Depot", "Ada's cottage", "Yard\nNorth side", "Übergang 2", "x"];
const ZONE_NAMES = ["Harbour", "Club corner", "Fiddle yard", "Zone 1"];
const TITLES = ["Who builds what", "Key", ""];
const ROW_LABELS = ["Town", "Trains only", "Spare"];
const TEXT_HEIGHTS = [1, 2, 4, 8];
const BUILDERS = ["Ada", "Grace", "Lin", "Søren", "Mary"];
const MOST_BUILDERS = 5;
const MODEL_NAMES = ["Signal box", "Ada's depot", ""];
const DEFAULT_LEGEND_COLOR = "#d9822b";
const NEW_ROW_LABEL = "New row";
const POLYGONS: ReadonlyArray<ReadonlyArray<Ground>> = [
  [
    [0, 0],
    [10, 0],
    [10, 8],
  ],
  [
    [0, 0],
    [12, 0],
    [12, 8],
    [0, 8],
  ],
  [
    [0, 0],
    [12, 0],
    [12, 6],
    [6, 6],
    [6, 12],
    [0, 12],
  ],
  [
    [0, 0],
    [8, 2],
    [14, 10],
    [6, 14],
    [-2, 8],
  ],
];
const EVENT_VALUES: Readonly<Record<(typeof EVENT_FIELDS)[number], ReadonlyArray<string>>> = {
  title: ["Spring Train Show", "Club night", ""],
  author: ["Ada", "A builder", ""],
  club: ["Northern LUG", ""],
  event: ["Brick Days", ""],
  venue: ["Town hall", "Hall 2", ""],
  startDate: ["2027-03-14", "2027-06-01", ""],
  endDate: ["2027-06-02", "2027-12-24", ""],
  comment: ["Bring spare track.\nDoors open at nine.", "", "Tables are 75 cm high"],
};

function copies(session: WalkSession) {
  return session.editor
    .placedCopies(new Set(session.items.values()))
    .toSorted((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : a.x - b.x || a.z - b.z));
}

function pressed(session: WalkSession, [x, z]: Ground): boolean {
  session.backend.aim(x, z);
  session.editor.pointerMove(0, 0);
  return session.editor.dragStart(0, 0);
}

function clicked(session: WalkSession, at: Ground): void {
  if (pressed(session, at)) session.editor.dragEnd(0, 0, 0);
}

function dragged(session: WalkSession, from: Ground, to: Ground): void {
  if (!pressed(session, from)) return;
  session.backend.aim(...to);
  session.editor.pointerMove(0, 0);
  session.editor.dragMove(0, 0);
  session.editor.dragEnd(0, 0, 0);
}

function withTool(session: WalkSession, tool: NoteKind, work: () => void): void {
  const { editor } = session;
  editor.chooseItem(null);
  editor.setNoteTool(tool);
  if (editor.snapshot().mode === tool) work();
  editor.setNoteTool(null);
}

function pickedNote(session: WalkSession, kind: NoteKind, at: Ground): SelectedNoteView | null {
  const { editor } = session;
  const depth = editor.snapshot().history.undoDepth;
  clicked(session, at);
  if (editor.snapshot().history.undoDepth !== depth) return null;
  const selected = editor.snapshot().noteTool?.selected ?? null;
  return selected?.note.kind === kind ? selected : null;
}

function builderId(session: WalkSession, builder: number): number | null {
  return session.container.get(CONTRIBUTOR_ROSTER).contributors()[builder]?.id ?? null;
}

function changedBody(
  session: WalkSession,
  note: NoteRecordV2,
  change: PanelChange,
): NoteBody | null {
  const { index: _index, ...body } = note;
  switch (change.set) {
    case "text":
      return body.kind === "text" ? { ...body, text: change.text } : null;
    case "name":
      return body.kind === "zone" ? { ...body, name: change.name } : null;
    case "color":
      return body.kind === "legend" ? null : { ...body, color: change.color };
    case "height":
      return body.kind === "text" ? { ...body, heightStuds: change.studs } : null;
    case "rot":
      return body.kind === "text" ? { ...body, rot: change.rot } : null;
    case "owner": {
      if (body.kind !== "zone") return null;
      const { owner: _previous, ...unowned } = body;
      if (change.builder === null) return unowned;
      const owner = builderId(session, change.builder);
      return owner === null ? null : { ...unowned, owner };
    }
    case "title": {
      if (body.kind !== "legend") return null;
      const { title: _previous, ...untitled } = body;
      const trimmed = change.title.trim();
      return trimmed === "" ? untitled : { ...untitled, title: trimmed };
    }
    case "row":
      return body.kind === "legend"
        ? {
            ...body,
            entries: body.entries.map((entry, row) =>
              row === change.row ? { color: change.color, label: change.label.trim() } : entry,
            ),
          }
        : null;
    case "add-row":
      return body.kind === "legend"
        ? {
            ...body,
            entries: [
              ...body.entries,
              { color: body.entries.at(-1)?.color ?? DEFAULT_LEGEND_COLOR, label: NEW_ROW_LABEL },
            ],
          }
        : null;
    case "remove-row":
      return body.kind === "legend" && body.entries.length > 1
        ? { ...body, entries: body.entries.filter((_, row) => row !== change.row) }
        : null;
    case "zone-colours": {
      const entries = session.container.get(NOTE_EDIT_SESSION).legendEntries();
      return body.kind === "legend" && entries.length > 0
        ? { ...body, entries: [...entries] }
        : null;
    }
    default: {
      const unhandled: never = change;
      throw new Error(`unhandled change ${JSON.stringify(unhandled)}`);
    }
  }
}

function selectedCopies(session: WalkSession, indexes: ReadonlyArray<number>): void {
  const placed = copies(session);
  session.editor.chooseItem(null);
  session.editor.selectPlacements(indexes.flatMap((index) => placed[index]?.key ?? []));
}

function selectedAt(session: WalkSession, spots: ReadonlyArray<Ground>): boolean {
  const { editor } = session;
  const keys = copies(session)
    .filter((copy) => spots.some(([x, z]) => copy.x === x && copy.z === z))
    .map((copy) => copy.key);
  editor.chooseItem(null);
  if (keys.length === 0) return false;
  editor.selectPlacements(keys);
  return editor.snapshot().selection !== null;
}

function ruledModel(session: WalkSession, step: Extract<NoteStep, { op: "ruled-model" }>): void {
  const { editor } = session;
  const together =
    step.act === "group" && step.beside !== null ? [step.at, step.beside] : [step.at];
  if (!selectedAt(session, together)) return;
  switch (step.act) {
    case "delete":
      editor.deleteSelection(0);
      return;
    case "move":
      editor.moveSelectionBy(step.by[0], step.by[1], 0);
      return;
    case "turn":
      editor.rotate(0, 1);
      return;
    case "group":
      editor.groupSelection(0);
      return;
    case "ungroup":
      editor.ungroupSelection(0);
      return;
    default: {
      const unhandled: never = step.act;
      throw new Error(`unhandled act ${String(unhandled)}`);
    }
  }
}

function rosterChange(session: WalkSession, step: Extract<NoteStep, { op: "builder" }>): void {
  const roster = session.container.get(CONTRIBUTOR_ROSTER);
  if (step.builder === null) {
    if (step.name !== null) roster.add(step.name);
    return;
  }
  const id = builderId(session, step.builder);
  if (id === null) return;
  roster.update(id, {
    ...(step.name === null ? {} : { name: step.name }),
    ...(step.color === null ? {} : { color: step.color }),
  });
}

function apply(session: WalkSession, step: NoteStep): void {
  const { editor, container } = session;
  const notes = container.get(NOTE_EDIT_SESSION);
  switch (step.op) {
    case "note-ruler":
      withTool(session, "ruler", () => dragged(session, step.from, step.to));
      return;
    case "note-label":
      withTool(session, "text", () => clicked(session, step.at));
      return;
    case "note-zone":
      withTool(session, "zone", () => dragged(session, step.from, step.to));
      return;
    case "note-polygon":
      withTool(session, "zone", () => {
        for (const corner of step.corners) clicked(session, corner);
        editor.finishNote();
      });
      return;
    case "note-legend":
      withTool(session, "legend", () => clicked(session, step.at));
      return;
    case "note-edit":
      withTool(session, step.kind, () => {
        const selected = pickedNote(session, step.kind, step.at);
        const body = selected && changedBody(session, selected.note, step.change);
        if (body) notes.updateSelected(body);
      });
      return;
    case "note-drag":
      withTool(session, step.kind, () => dragged(session, step.from, step.to));
      return;
    case "note-reshape":
      withTool(session, step.kind, () => {
        if (pickedNote(session, step.kind, step.at)) dragged(session, step.grab, step.to);
      });
      return;
    case "note-turn":
      withTool(session, "text", () => {
        if (pickedNote(session, "text", step.at)) editor.rotate(0, step.direction);
      });
      return;
    case "note-delete":
      withTool(session, step.kind, () => {
        if (pickedNote(session, step.kind, step.at)) editor.deleteSelection(0);
      });
      return;
    case "ruled-model":
      ruledModel(session, step);
      return;
    case "own": {
      selectedCopies(session, step.copies);
      const owner = step.builder === null ? null : builderId(session, step.builder);
      if (step.builder !== null && owner === null) return;
      editor.labelSelection({ owner, ...(step.name === null ? {} : { name: step.name }) }, 0);
      return;
    }
    case "own-new": {
      selectedCopies(session, step.copies);
      const added = container.get(CONTRIBUTOR_ROSTER).add(step.builder);
      if (added.ok) editor.labelSelection({ owner: added.value }, 0);
      return;
    }
    case "builder": {
      const depth = editor.snapshot().history.undoDepth;
      rosterChange(session, step);
      if (editor.snapshot().history.undoDepth !== depth) {
        throw new Error(
          "a roster change recorded an undo step, and the roster isn't in the history",
        );
      }
      return;
    }
    case "event-details":
      container.get(EVENT_DETAILS).edit(step.draft);
      return;
    case "dismiss-notes":
      editor.dismissSelectionNotes();
      return;
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function insideOf(outline: ReadonlyArray<readonly [number, number]>): Ground | null {
  const xs = outline.map(([x]) => x);
  const zs = outline.map(([, z]) => z);
  const tries: Ground[] = [
    [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2],
  ];
  outline.forEach(([x, z], i) => {
    const [bx = x, bz = z] = outline[(i + 1) % outline.length] ?? [];
    const [cx = x, cz = z] = outline[(i + 2) % outline.length] ?? [];
    tries.push([Math.round((x + bx + cx) / 3), Math.round((z + bz + cz) / 3)]);
  });
  return tries.find(([x, z]) => zoneContains(outline, x, z)) ?? null;
}

function handleOf(note: NoteRecordV2): Ground | null {
  switch (note.kind) {
    case "zone":
      return insideOf(note.outline);
    case "text":
    case "legend":
      return [note.x, note.z];
    case "ruler": {
      const { ax, az, bx, bz } = rulerSpan(note);
      return [(ax + bx) / 2, (az + bz) / 2];
    }
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled note ${String(unhandled)}`);
    }
  }
}

function fine(random: () => number): Ground {
  const [x, z] = spot(random, 2);
  return [x + below(random, 2 * STUD), z + below(random, 2 * STUD)];
}

function studs(random: () => number, reach: number): number {
  return (1 + below(random, reach)) * STUD * (random() < 0.5 ? 1 : -1);
}

function drawn(session: WalkSession, random: () => number): NoteStep {
  const placed = copies(session);
  const roll = random();
  const zoned = session.container
    .get(ANNOTATION_SERVICE)
    .records()
    .some((note) => note.kind === "zone");
  if (roll < 0.36) {
    const end = (share: number): Ground => {
      const copy = placed.length > 0 && random() < share ? pick(placed, random) : null;
      return copy ? [copy.x, copy.z] : fine(random);
    };
    return { op: "note-ruler", from: end(0.7), to: end(0.3) };
  }
  if (roll < 0.48) return { op: "note-label", at: spot(random, 2) };
  if (roll < 0.64 || (roll >= 0.84 && !zoned)) {
    const from = spot(random, 2);
    return {
      op: "note-zone",
      from,
      to: [from[0] + studs(random, 16), from[1] + studs(random, 16)],
    };
  }
  if (roll < 0.84) {
    const [x, z] = spot(random, 2);
    return {
      op: "note-polygon",
      corners: pick(POLYGONS, random).map(([dx, dz]) => [x + dx * STUD, z + dz * STUD]),
    };
  }
  return { op: "note-legend", at: spot(random, 2) };
}

function panelChange(session: WalkSession, note: NoteRecordV2, random: () => number): PanelChange {
  const builders = session.container.get(CONTRIBUTOR_ROSTER).contributors().length;
  const color: PanelChange = { set: "color", color: pick(COLOURS, random) };
  switch (note.kind) {
    case "text":
      return pick<PanelChange>(
        [
          { set: "text", text: pick(TEXTS, random) },
          { set: "height", studs: pick(TEXT_HEIGHTS, random) },
          { set: "rot", rot: below(random, 4) },
          color,
        ],
        random,
      );
    case "zone":
      return pick<PanelChange>(
        [
          { set: "name", name: pick(ZONE_NAMES, random) },
          color,
          {
            set: "owner",
            builder: builders > 0 && random() < 0.8 ? below(random, builders) : null,
          },
        ],
        random,
      );
    case "ruler":
      return color;
    case "legend":
      return pick<PanelChange>(
        [
          { set: "title", title: pick(TITLES, random) },
          {
            set: "row",
            row: below(random, note.entries.length),
            label: pick(ROW_LABELS, random),
            color: pick(COLOURS, random),
          },
          { set: "add-row" },
          { set: "remove-row", row: below(random, note.entries.length) },
          { set: "zone-colours" },
        ],
        random,
      );
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled note ${String(unhandled)}`);
    }
  }
}

function reshaped(
  session: WalkSession,
  note: NoteRecordV2,
  at: Ground,
  random: () => number,
): NoteStep | null {
  if (note.kind === "zone") {
    const [x, z] = pick(note.outline, random);
    return {
      op: "note-reshape",
      kind: "zone",
      at,
      grab: [x, z],
      to: [x + studs(random, 6), z + studs(random, 6)],
    };
  }
  if (note.kind !== "ruler") return null;
  const { ax, az, bx, bz } = rulerSpan(note);
  const placed = copies(session);
  const copy = placed.length > 0 && random() < 0.5 ? pick(placed, random) : null;
  return {
    op: "note-reshape",
    kind: "ruler",
    at,
    grab: random() < 0.5 ? [ax, az] : [bx, bz],
    to: copy ? [copy.x, copy.z] : fine(random),
  };
}

function ruledStep(session: WalkSession, random: () => number): NoteStep | null {
  const ends = session.container
    .get(ANNOTATION_SERVICE)
    .records()
    .flatMap((note) => (note.kind === "ruler" ? [note.from, note.to] : []))
    .flatMap((end): Ground[] => (end.on === "model" ? [[end.x, end.z]] : []));
  if (ends.length === 0) return null;
  const at = pick(ends, random);
  const others = copies(session).filter((copy) => copy.x !== at[0] || copy.z !== at[1]);
  const other = others.length > 0 ? pick(others, random) : null;
  const act = pick<ModelAct>(
    ["delete", "delete", "delete", "move", "move", "turn", "turn", "group", "group", "ungroup"],
    random,
  );
  return {
    op: "ruled-model",
    at,
    beside: other ? [other.x, other.z] : null,
    act,
    by: [studs(random, 16), random() < 0.5 ? 0 : studs(random, 16)],
  };
}

function someCopies(session: WalkSession, random: () => number): ReadonlyArray<number> {
  const placed = copies(session).length;
  const picked = new Set<number>();
  const count = 1 + below(random, Math.min(3, placed));
  while (picked.size < count) picked.add(below(random, placed));
  return [...picked].toSorted((a, b) => a - b);
}

function rosterStep(session: WalkSession, random: () => number): NoteStep {
  const builders = session.container.get(CONTRIBUTOR_ROSTER).contributors().length;
  if (builders === 0 || (builders < MOST_BUILDERS && random() < 0.4)) {
    return { op: "builder", builder: null, name: pick(BUILDERS, random), color: null };
  }
  const rename = random() < 0.5;
  return {
    op: "builder",
    builder: below(random, builders),
    name: rename ? `${pick(BUILDERS, random)} ${below(random, 9)}` : null,
    color: rename ? null : pick(COLOURS, random),
  };
}

function eventStep(session: WalkSession, random: () => number): NoteStep {
  const draft = { ...eventDraft(session.container.get(EVENT_DETAILS).event()) };
  const changes = 1 + below(random, 2);
  for (let change = 0; change < changes; change++) {
    const field = pick(EVENT_FIELDS, random);
    draft[field] = pick(
      EVENT_VALUES[field].filter((value) => value !== draft[field]),
      random,
    );
  }
  return { op: "event-details", draft };
}

function ownStep(session: WalkSession, random: () => number): NoteStep {
  const builders = session.container.get(CONTRIBUTOR_ROSTER).contributors().length;
  if (builders < MOST_BUILDERS && random() < 0.12) {
    return { op: "own-new", copies: someCopies(session, random), builder: pick(BUILDERS, random) };
  }
  return {
    op: "own",
    copies: someCopies(session, random),
    builder: builders > 0 && random() < 0.85 ? below(random, builders) : null,
    name: random() < 0.3 ? pick(MODEL_NAMES, random) : null,
  };
}

function next(session: WalkSession, random: () => number): NoteStep | null {
  const records = session.container.get(ANNOTATION_SERVICE).records();
  const some = (...kinds: ReadonlyArray<NoteKind>): NoteRecordV2 | null => {
    const fitting = records.filter((note) => kinds.includes(note.kind));
    return fitting.length > 0 ? pick(fitting, random) : null;
  };
  const roll = random();
  if (roll < 0.25 || records.length === 0) return drawn(session, random);
  if (roll < 0.39) return ruledStep(session, random) ?? drawn(session, random);
  if (roll < 0.46) return eventStep(session, random);
  if (roll < 0.49) return rosterStep(session, random);
  if (roll < 0.495) return { op: "dismiss-notes" };
  if (roll < 0.59) return copies(session).length > 0 ? ownStep(session, random) : null;
  const note =
    roll < 0.7
      ? some("zone", "text", "ruler", "legend")
      : roll < 0.77
        ? some("zone", "text", "legend")
        : roll < 0.86
          ? some("zone", "ruler")
          : roll < 0.94
            ? some("text")
            : some("zone", "text", "ruler", "legend");
  const at = note && handleOf(note);
  if (note === null || at === null) {
    return roll >= 0.86 && roll < 0.94
      ? { op: "note-label", at: spot(random, 2) }
      : drawn(session, random);
  }
  const { kind } = note;
  if (roll < 0.7) return { op: "note-edit", kind, at, change: panelChange(session, note, random) };
  if (roll < 0.77 && kind !== "ruler") {
    const to: Ground = [at[0] + studs(random, 12), at[1] + studs(random, 12)];
    return { op: "note-drag", kind, from: at, to };
  }
  if (roll < 0.86) return reshaped(session, note, at, random);
  if (roll < 0.94) return { op: "note-turn", at, direction: random() < 0.5 ? 1 : -1 };
  return { op: "note-delete", kind, at };
}

function builderName(session: WalkSession, id: number): string {
  return session.container.get(CONTRIBUTOR_ROSTER).contributor(id)?.name ?? `no builder ${id}`;
}

function shownNote(session: WalkSession, note: NoteRecordV2): string {
  const { index: _index, ...body } = note;
  return sortedJson(
    body.kind === "zone" && body.owner !== undefined
      ? { ...body, owner: builderName(session, body.owner) }
      : body,
  );
}

function brought(session: WalkSession, builder: number | null) {
  const { placements, brought: named } = session.editor.bomInput({ kind: "builder", builder });
  return {
    builder: builder === null ? null : builderName(session, builder),
    placements,
    named: (named ?? [])
      .map(({ name, model, quantity }) => `${quantity} × ${name} (${model})`)
      .toSorted(),
  };
}

function live(session: WalkSession) {
  const { editor, container } = session;
  const notes = container.get(NOTE_EDIT_SESSION);
  const builders = container.get(CONTRIBUTOR_ROSTER).contributors();
  return {
    notes: container
      .get(ANNOTATION_SERVICE)
      .records()
      .map((note) => shownNote(session, note))
      .toSorted(),
    texts: notes
      .texts()
      .map(({ note }) => shownNote(session, note))
      .toSorted(),
    legends: notes
      .legends()
      .map(({ note }) => shownNote(session, note))
      .toSorted(),
    labels: editor
      .snapshot()
      .labels.filter(({ kind }) => kind === "note" || kind === "ruler")
      .map(({ kind, text, x, z }) => `${kind} ${text} ${x} ${z}`)
      .toSorted(),
    roster: builders.map(({ name, color }) => `${name} ${color}`).toSorted(),
    owners: [null, ...builders.map(({ id }) => id)]
      .map((builder) => sortedJson(brought(session, builder)))
      .toSorted(),
    event: container.get(EVENT_DETAILS).event(),
  };
}

export const NOTE_WALK: WalkFamily = {
  name: "notes",
  weight: 3,
  async prepare(session) {
    const roster = session.container.get(CONTRIBUTOR_ROSTER);
    for (const name of BUILDERS.slice(0, 2)) roster.add(name);
  },
  next,
  async apply(session, step) {
    if (!isNoteStep(step)) return false;
    apply(session, step);
    return true;
  },
  live,
  offTheRecord: OFF_THE_RECORD_OPS,
};
