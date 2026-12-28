import {
  consistMembers,
  type AppliedEdit,
  type ConsistHandle,
  type ConsistPose,
  type EditKind,
  type EditSummary,
  type GroupAction,
  type LayerAction,
  type PlacementHandle,
  type PlacementRef,
  type TaggedPose,
  type TrackPieceAt,
} from "@brr/domain";
import type { Change, Subject } from "@brr/schema/outcome";
import { countedNoun, placedNoun } from "./count-nouns.ts";
import { CHANGE, SUBJECT, type ChangeCode } from "./outcome-codes.ts";
import type { OutcomeAction } from "./outcome-text.ts";

export interface EditSubjectNames {
  placement(refId: number): string;
  isLoosePart(refId: number): boolean;
  train(pose: ConsistPose): string;
  trainId(handle: ConsistHandle): string;
}

export type JoiningPins = Pick<WeakSet<PlacementRef>, "has">;

export function placementSubjectId(handle: PlacementHandle): string {
  return `${handle.chunkKey}:${handle.slot}:${handle.generation}`;
}

export function placementSubject(handle: PlacementHandle, name: string): Subject {
  return { kind: SUBJECT.placement, id: placementSubjectId(handle), name };
}

function placedSubject(
  handle: PlacementHandle,
  pose: TaggedPose,
  names: EditSubjectNames,
): Subject {
  const subject = placementSubject(handle, placementName(pose, names));
  return names.isLoosePart(pose.refId) ? { ...subject, kind: SUBJECT.loosePart } : subject;
}

function pieceSubject({ index }: TrackPieceAt): Subject {
  return { kind: SUBJECT.trackPiece, id: String(index) };
}

function placementName(pose: TaggedPose, names: EditSubjectNames): string {
  return pose.name ?? names.placement(pose.refId);
}

function keptPlacementChange(kind: EditKind, subject: Subject): Change {
  return kind === "label"
    ? { kind: "extension", code: CHANGE.labelled, subjects: [subject] }
    : { kind: "moved", subject };
}

function pinsAdded(
  edit: AppliedEdit,
  names: EditSubjectNames,
  joiningPins: JoiningPins,
): ReadonlyArray<Subject> {
  if (edit.step === "undo") return [];
  return edit.changes.flatMap(({ placement, from, to, added }) =>
    joiningPins.has(placement) && !from && to && added
      ? [placementSubject(added, placementName(to, names))]
      : [],
  );
}

function groupsOneModelWithItsPins(edit: AppliedEdit, pins: number): boolean {
  const [group = null] = edit.groups?.groups ?? [];
  if (pins === 0 || group === null) return false;
  return edit.changes.filter(({ to }) => to?.group === group).length === pins + 1;
}

function placementChanges(
  edit: AppliedEdit,
  names: EditSubjectNames,
  pins: ReadonlySet<string>,
  out: Change[],
): void {
  for (const { from, to, added, removed } of edit.changes) {
    if (!from && added && pins.has(placementSubjectId(added))) continue;
    const before = from && removed ? placedSubject(removed, from, names) : null;
    const after = to && added ? placedSubject(added, to, names) : null;
    if (before && after) {
      out.push(
        from?.refId === to?.refId
          ? keptPlacementChange(edit.kind, after)
          : { kind: "replaced", subject: before, by: after },
      );
    } else if (after) out.push({ kind: "added", subject: after });
    else if (before) out.push({ kind: "removed", subject: before });
  }
}

function takenOutVehicles(edit: AppliedEdit, names: EditSubjectNames): ReadonlyArray<Subject> {
  if (edit.kind !== "remove") return [];
  const stood = edit.consists.filter(({ from }) => from !== null);
  const [only] = stood;
  if (stood.length !== 1 || !only?.from || !only.to || !only.removed) return [];
  const left = new Map<number, number>();
  for (const { to } of edit.consists) {
    if (!to) continue;
    for (const { refId } of consistMembers(to)) left.set(refId, (left.get(refId) ?? 0) + 1);
  }
  const train = names.trainId(only.removed);
  const taken: Subject[] = [];
  consistMembers(only.from).forEach(({ refId }, member) => {
    const kept = left.get(refId) ?? 0;
    if (kept > 0) left.set(refId, kept - 1);
    else
      taken.push({ kind: SUBJECT.vehicle, id: `${train}:${member}`, name: names.placement(refId) });
  });
  return [...left.values()].some((kept) => kept > 0) ? [] : taken;
}

function trainChanges(edit: AppliedEdit, names: EditSubjectNames, out: Change[]): void {
  const taken = takenOutVehicles(edit, names);
  if (taken.length > 0) {
    for (const subject of taken) out.push({ kind: "removed", subject });
    return;
  }
  for (const { consist, from, to, added, removed } of edit.consists) {
    const subject = (handle: ConsistHandle, pose: ConsistPose): Subject => ({
      kind: SUBJECT.train,
      id: names.trainId(handle),
      name: names.train(pose),
    });
    const kept = removed === null && added === null ? consist.handle : null;
    if (from && to && kept) {
      out.push(keptPlacementChange("label", subject(kept, to)));
      continue;
    }
    const before = from && removed ? subject(removed, from) : null;
    const after = to && added ? subject(added, to) : null;
    if (before && after) out.push({ kind: "moved", subject: after });
    else if (after) out.push({ kind: "added", subject: after });
    else if (before) out.push({ kind: "removed", subject: before });
  }
}

function trackChanges(edit: AppliedEdit, out: Change[]): void {
  const lifted = new Map(edit.track.lift.map((piece) => [piece.index, piece]));
  for (const laid of edit.track.lay) {
    const was = lifted.get(laid.index);
    lifted.delete(laid.index);
    if (!was) out.push({ kind: "added", subject: pieceSubject(laid) });
    else if (was.piece === laid.piece) out.push({ kind: "moved", subject: pieceSubject(laid) });
    else out.push({ kind: "replaced", subject: pieceSubject(was), by: pieceSubject(laid) });
  }
  for (const piece of lifted.values()) out.push({ kind: "removed", subject: pieceSubject(piece) });
}

const GROUP_CHANGES: Readonly<
  Record<GroupAction, { readonly code: ChangeCode; readonly named: "before" | "after" }>
> = {
  group: { code: CHANGE.grouped, named: "after" },
  ungroup: { code: CHANGE.ungrouped, named: "before" },
  label: { code: CHANGE.labelled, named: "after" },
};

function documentChanges(edit: AppliedEdit, pins: number, out: Change[]): void {
  if (edit.plan) out.push({ kind: "extension", code: CHANGE.planEdited, subjects: [] });
  if (edit.notes) out.push({ kind: "extension", code: CHANGE.notesEdited, subjects: [] });
  if (edit.event) out.push({ kind: "extension", code: CHANGE.eventEdited, subjects: [] });
  if (edit.stations) out.push({ kind: "extension", code: CHANGE.stationsEdited, subjects: [] });
  if (edit.rulers) out.push({ kind: "extension", code: CHANGE.rulersEdited, subjects: [] });
  if (edit.layers) {
    const name = (
      edit.layers.after.layer(edit.layers.layer) ?? edit.layers.before.layer(edit.layers.layer)
    )?.name;
    const layer: Subject = {
      kind: SUBJECT.layer,
      id: String(edit.layers.layer),
      ...(name === undefined ? {} : { name }),
    };
    out.push({ kind: "extension", code: CHANGE.layerEdited, subjects: [layer] });
  }
  if (edit.groups && !groupsOneModelWithItsPins(edit, pins)) {
    const { code, named } = GROUP_CHANGES[edit.groups.action];
    const groups = edit.groups[named];
    out.push({
      kind: "extension",
      code,
      subjects: edit.groups.groups.map((id) => {
        const name = groups.group(id)?.name;
        return { kind: SUBJECT.group, id: String(id), ...(name === undefined ? {} : { name }) };
      }),
    });
  }
}

export function layoutChanges(
  edit: AppliedEdit,
  names: EditSubjectNames,
  joiningPins: JoiningPins,
): Change[] {
  const changes: Change[] = [];
  const pins = pinsAdded(edit, names, joiningPins);
  placementChanges(edit, names, new Set(pins.map(({ id }) => id)), changes);
  trainChanges(edit, names, changes);
  trackChanges(edit, changes);
  return changes;
}

export function editChanges(
  edit: AppliedEdit,
  names: EditSubjectNames,
  joiningPins: JoiningPins,
): Change[] {
  const changes = layoutChanges(edit, names, joiningPins);
  const pins = pinsAdded(edit, names, joiningPins);
  documentChanges(edit, pins.length, changes);
  if (pins.length > 0) {
    changes.push({ kind: "extension", code: CHANGE.pinned, subjects: [...pins] });
  }
  return changes;
}

function counted(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
}

const LAYER_ACTIONS: Readonly<Record<LayerAction, readonly [string, string]>> = {
  create: ["New layer", "Made layer"],
  rename: ["Rename layer to", "Renamed layer to"],
  move: ["Reorder layer", "Reordered layer"],
  show: ["Show layer", "Showed layer"],
  hide: ["Hide layer", "Hid layer"],
  lock: ["Lock layer", "Locked layer"],
  unlock: ["Unlock layer", "Unlocked layer"],
  opacity: ["Set the opacity of layer", "Set the opacity of layer"],
  remove: ["Remove layer", "Removed layer"],
};

const GROUP_ACTIONS: Readonly<Record<GroupAction, readonly [string, string]>> = {
  group: ["Group as", "Grouped as"],
  ungroup: ["Ungroup", "Ungrouped"],
  label: ["Set the name and owner of group", "Set the name and owner of group"],
};

function quoted(names: ReadonlyArray<string>): string {
  return names.map((name) => `"${name}"`).join(", ");
}

function openedPlan(
  { plan, placements, pieces }: Extract<EditSummary, { readonly kind: "open-plan" }>,
  looseParts: number,
): string {
  const held = [
    ...(placements === 0 ? [] : [countedNoun(placements, placedNoun(placements, looseParts))]),
    ...(pieces === 0 ? [] : [counted(pieces, "track piece", "track pieces")]),
  ];
  return held.length === 0 ? quoted([plan]) : `${quoted([plan])} with ${held.join(" and ")}`;
}

function loosePartsIn(edit: AppliedEdit, names: EditSubjectNames): number {
  let looseParts = 0;
  for (const { from, to } of edit.changes) {
    const pose = to ?? from;
    if (pose !== null && names.isLoosePart(pose.refId)) looseParts++;
  }
  return looseParts;
}

export function editAction(
  summary: EditSummary,
  edit: AppliedEdit,
  names: EditSubjectNames,
): OutcomeAction {
  switch (summary.kind) {
    case "place":
      return { name: "Place", done: "Placed" };
    case "fill":
      return { name: "Fill", done: "Filled" };
    case "replace":
      return {
        name: "Replace",
        done: "Replaced",
        object:
          summary.pieces > 0
            ? counted(summary.pieces, "track piece", "track pieces")
            : counted(summary.placements, "placed copy", "placed copies"),
      };
    case "rotate":
      return { name: "Rotate", done: "Rotated" };
    case "move":
      return { name: "Move", done: "Moved" };
    case "remove":
      return { name: "Delete", done: "Deleted" };
    case "take-out":
      return { name: "Take out", done: "Took out" };
    case "put-back":
      return { name: "Put back", done: "Reassembled", primaryOnly: true };
    case "lay-track":
      return { name: "Lay", done: "Laid" };
    case "throw-switch":
      return {
        name: "Throw",
        done: "Threw",
        object: counted(summary.switches.length, "switch", "switches"),
      };
    case "swap-switch":
      return {
        name: "Swap the hand of",
        done: "Swapped the hand of",
        object: counted(summary.switches.length, "switch", "switches"),
      };
    case "plan":
      return { name: "Edit the plan", done: "Edited the plan", object: "" };
    case "note":
      return { name: "Edit notes", done: "Edited notes", object: "" };
    case "event":
      return { name: "Edit event details", done: "Edited event details", object: "" };
    case "station":
      return { name: "Edit stations", done: "Edited stations", object: "" };
    case "label":
      return summary.trainRename
        ? { name: "Rename", done: "Renamed" }
        : { name: "Set the name and owner of", done: "Set the name and owner of" };
    case "open-plan":
      return {
        name: "Open plan",
        done: "Opened plan",
        object: openedPlan(summary, loosePartsIn(edit, names)),
      };
    case "layer": {
      const [name, done] = LAYER_ACTIONS[summary.action];
      return { name, done, object: quoted([summary.name]) };
    }
    case "move-to-layer":
      return { name: "Move to another layer", done: "Moved to another layer" };
    case "group": {
      const [name, done] = GROUP_ACTIONS[summary.action];
      return { name, done, object: quoted(summary.names) };
    }
    case "ruler":
      if (summary.removed === 0) return { name: "Lay", done: "Laid", object: "a ruler" };
      return {
        name: "Remove",
        done: "Removed",
        object: summary.removed === 1 ? "a ruler" : counted(summary.removed, "ruler", "rulers"),
      };
    default: {
      const unhandled: never = summary;
      throw new Error(`unhandled edit ${JSON.stringify(unhandled)}`);
    }
  }
}
