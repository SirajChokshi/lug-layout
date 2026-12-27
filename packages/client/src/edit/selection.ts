import { isLoosePart } from "../outcomes/count-nouns.ts";
import type { AssemblyNodeKind, ConsistHandle, TrackChange, TrackPieceAt } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import type { WorldBox } from "@brr/render";
import { latticeCentre, unionBox, type LatticePoint } from "./group-transform.ts";
import type { PlacedModel } from "./placed-chunks.ts";
import { turnedSize, type ItemSize } from "./size-labels.ts";
import type { Lever } from "./track-pieces.ts";

export interface ModelSelectionView {
  readonly kind: "model";
  readonly item: string;
  readonly label: string;
  readonly yPlates: number;
  readonly rot: number;
  readonly box: WorldBox;
  readonly assembly: AssemblyView | null;
}

export interface TrackSelectionView {
  readonly kind: "track";
  readonly item: string;
  readonly label: string;
  readonly centreX: number;
  readonly centreZ: number;
  readonly yPlates: number;
  readonly heading: number;
  readonly box: WorldBox;
  readonly lever: Lever | null;
  readonly otherHand: string | null;
  readonly size: ItemSize;
}

export interface TrainSelectionView {
  readonly kind: "train";
  readonly slot: number;
  readonly renamable: boolean;
  readonly item: string;
  readonly label: string;
  readonly named: boolean;
  readonly vehicles: number;
  readonly lengthLdu: number;
  readonly box: WorldBox;
}

export interface AssemblyStepView {
  readonly node: number;
  readonly label: string;
}

export interface AssemblyChildView {
  readonly node: number;
  readonly label: string;
  readonly kind: AssemblyNodeKind;
  readonly parts: number;
  readonly pieces: number;
}

export interface AssemblyView {
  readonly path: ReadonlyArray<AssemblyStepView>;
  readonly children: ReadonlyArray<AssemblyChildView>;
}

export interface ChildSelectionView {
  readonly kind: "child";
  readonly item: string;
  readonly label: string;
  readonly of: string;
  readonly yPlates: number;
  readonly box: WorldBox;
  readonly assembly: AssemblyView;
}

export interface VehicleSelectionView {
  readonly kind: "vehicle";
  readonly item: string;
  readonly label: string;
  readonly train: string;
  readonly position: number;
  readonly count: number;
  readonly reversed: boolean;
  readonly couplers: { readonly front: boolean; readonly rear: boolean };
  readonly box: WorldBox;
}

export type SelectionItemView =
  | ModelSelectionView
  | ChildSelectionView
  | TrackSelectionView
  | TrainSelectionView
  | VehicleSelectionView;

function selectionSize(
  picked: ReadonlyArray<SelectionMember>,
  members: ReadonlyArray<SelectionItemView>,
  box: WorldBox,
  views: SelectionViews,
): ItemSize {
  const [only, second] = picked;
  if (only?.kind === "model" && second === undefined) {
    return turnedSize(views.modelSize(only.model), only.model.handle.rot);
  }
  const [view] = members;
  if (view?.kind === "track" && members.length === 1 && view.size.kind !== "none") {
    return view.size;
  }
  return { kind: "field", studs: null, reachLdu: [box.maxX - box.minX, box.maxZ - box.minZ] };
}

export interface SelectionTally {
  readonly models: number;
  readonly looseParts?: number;
  readonly pieces: number;
  readonly trains: number;
}

export interface SelectionGrouping {
  readonly groups: ReadonlyArray<string>;
  readonly groupIds: ReadonlyArray<number>;
  readonly loose: number;
}

type LabelTarget = "model" | "models" | "group";

export interface GroupMemberOwners {
  readonly owner: number | null;
  readonly inherits: boolean;
  readonly nestedGroup: string | null;
  readonly models: ReadonlyArray<{ readonly name: string; readonly count: number }>;
  readonly track: number;
}

export interface GroupOwnership {
  readonly owner: number | null;
  readonly mixed: boolean;
  readonly members: ReadonlyArray<GroupMemberOwners>;
}

export interface SelectionLabels {
  readonly target: LabelTarget;
  readonly name: string | null;
  readonly unnamed: string;
  readonly owner: number | null;
  readonly mixedOwners: boolean;
  readonly fromGroup?: true;
  readonly groupMembers?: GroupOwnership;
}

export interface SelectionLabelPatch {
  readonly name?: string;
  readonly owner?: number | null;
}

export interface PutBackView {
  readonly key: string;
  readonly label: string;
}

export interface SelectionView extends SelectionGrouping {
  readonly putBack?: ReadonlyArray<PutBackView>;
  readonly primary: SelectionItemView;
  readonly members: ReadonlyArray<SelectionItemView>;
  readonly box: WorldBox;
  readonly tally: SelectionTally;
  readonly movable: boolean;
  readonly pivotStuds: { readonly x: number; readonly z: number } | null;
  readonly labels: SelectionLabels | null;
  readonly layer: SelectionLayer | null;
  readonly size: ItemSize;
}

export type SelectionLayer =
  | { readonly kind: "one"; readonly layer: number }
  | { readonly kind: "mixed" };

export type SelectionMember =
  | { readonly kind: "model"; readonly model: PlacedModel }
  | { readonly kind: "child"; readonly model: PlacedModel; readonly node: number }
  | { readonly kind: "track"; readonly placement: number }
  | { readonly kind: "train"; readonly train: ConsistHandle }
  | { readonly kind: "vehicle"; readonly train: ConsistHandle; readonly member: number };

export interface SelectionViews {
  model(model: PlacedModel): ModelSelectionView;
  child(model: PlacedModel, node: number): ChildSelectionView;
  piece(placement: number): TrackSelectionView;
  train(train: ConsistHandle): TrainSelectionView | null;
  vehicle(train: ConsistHandle, member: number): VehicleSelectionView | null;
  grouping(members: ReadonlyArray<SelectionMember>): SelectionGrouping;
  modelSize(model: PlacedModel): ItemSize;
  labels(
    members: ReadonlyArray<SelectionMember>,
    grouping: SelectionGrouping,
  ): SelectionLabels | null;
  layer(members: ReadonlyArray<SelectionMember>): SelectionLayer | null;
}

export function sameMember(a: SelectionMember, b: SelectionMember): boolean {
  switch (a.kind) {
    case "model":
      return b.kind === "model" && a.model === b.model;
    case "child":
      return b.kind === "child" && a.model === b.model && a.node === b.node;
    case "track":
      return b.kind === "track" && a.placement === b.placement;
    case "train":
      return b.kind === "train" && a.train === b.train;
    case "vehicle":
      return b.kind === "vehicle" && a.train === b.train && a.member === b.member;
    default: {
      const unhandled: never = a;
      throw new Error(`unhandled selection member ${String(unhandled)}`);
    }
  }
}

function numbersAt<Key>(numbers: Map<Key, Set<number>>, key: Key): Set<number> {
  const known = numbers.get(key);
  if (known) return known;
  const made = new Set<number>();
  numbers.set(key, made);
  return made;
}

class MemberSet {
  private readonly models = new Set<PlacedModel>();
  private readonly children = new Map<PlacedModel, Set<number>>();
  private readonly pieces = new Set<number>();
  private readonly trains = new Set<ConsistHandle>();
  private readonly vehicles = new Map<ConsistHandle, Set<number>>();

  constructor(members: ReadonlyArray<SelectionMember> = []) {
    for (const member of members) this.add(member);
  }

  has(member: SelectionMember): boolean {
    switch (member.kind) {
      case "model":
        return this.models.has(member.model);
      case "child":
        return this.children.get(member.model)?.has(member.node) === true;
      case "track":
        return this.pieces.has(member.placement);
      case "train":
        return this.trains.has(member.train);
      case "vehicle":
        return this.vehicles.get(member.train)?.has(member.member) === true;
      default: {
        const unhandled: never = member;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  }

  add(member: SelectionMember): boolean {
    if (this.has(member)) return false;
    switch (member.kind) {
      case "model":
        this.models.add(member.model);
        return true;
      case "child":
        numbersAt(this.children, member.model).add(member.node);
        return true;
      case "track":
        this.pieces.add(member.placement);
        return true;
      case "train":
        this.trains.add(member.train);
        return true;
      case "vehicle":
        numbersAt(this.vehicles, member.train).add(member.member);
        return true;
      default: {
        const unhandled: never = member;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  }
}

export function membersWithout(
  members: ReadonlyArray<SelectionMember>,
  others: ReadonlyArray<SelectionMember>,
): ReadonlyArray<SelectionMember> {
  const excluded = new MemberSet(others);
  return members.filter((member) => !excluded.has(member));
}

function sameIndices(a: ReadonlyArray<TrackPieceAt>, b: ReadonlyArray<TrackPieceAt>): boolean {
  return a.length === b.length && a.every((at, i) => at.index === b[i]?.index);
}

function placementThrough(placement: number, change: TrackChange): number | null {
  let at = placement;
  for (let i = change.lift.length - 1; i >= 0; i--) {
    const lifted = change.lift[i]?.index ?? at;
    if (lifted === at) return null;
    if (lifted < at) at--;
  }
  for (const laid of change.lay) {
    if (laid.index <= at) at++;
  }
  return at;
}

export function tallyOf(members: ReadonlyArray<SelectionMember>): SelectionTally {
  const count = (kind: SelectionMember["kind"]): number =>
    members.filter((member) => member.kind === kind).length;
  const looseParts = members.filter(
    (member) => member.kind === "model" && isLoosePart(member.model.placeable),
  ).length;
  return {
    models: count("model") + count("child"),
    ...(looseParts > 0 && { looseParts }),
    pieces: count("track"),
    trains: count("train") + count("vehicle"),
  };
}

export function boxesOf(
  members: ReadonlyArray<SelectionMember>,
  views: SelectionViews,
): ReadonlyArray<WorldBox> {
  return members.flatMap((member) =>
    member.kind === "model"
      ? [member.model.box]
      : itemViewsOf([member], views).map((view) => view.box),
  );
}

function itemViewsOf(
  members: ReadonlyArray<SelectionMember>,
  views: SelectionViews,
): ReadonlyArray<SelectionItemView> {
  return members.flatMap((member): SelectionItemView[] => {
    switch (member.kind) {
      case "model":
        return [views.model(member.model)];
      case "child":
        return [views.child(member.model, member.node)];
      case "track":
        return [views.piece(member.placement)];
      case "train": {
        const train = views.train(member.train);
        return train ? [train] : [];
      }
      case "vehicle": {
        const vehicle = views.vehicle(member.train, member.member);
        return vehicle ? [vehicle] : [];
      }
      default: {
        const unhandled: never = member;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  });
}

function isMovable(members: ReadonlyArray<SelectionMember>): boolean {
  return members.some(
    (member) => member.kind === "model" || member.kind === "child" || member.kind === "track",
  );
}

function actingMember(member: SelectionMember): SelectionMember {
  return member.kind === "child" ? { kind: "model", model: member.model } : member;
}

function isLive(member: SelectionMember): boolean {
  if (member.kind === "model" || member.kind === "child") return member.model.handle.live;
  if (member.kind === "train" || member.kind === "vehicle") return member.train.live;
  return true;
}

export class Selection {
  private picked: ReadonlyArray<SelectionMember> = [];
  private readonly setOf = new WeakMap<ReadonlyArray<SelectionMember>, MemberSet>();
  private pivot: LatticePoint | null = null;

  get members(): ReadonlyArray<SelectionMember> {
    return this.picked;
  }

  get models(): ReadonlyArray<PlacedModel> {
    return this.picked.flatMap((member) => (member.kind === "model" ? [member.model] : []));
  }

  get pieces(): ReadonlyArray<number> {
    return this.picked.flatMap((member) => (member.kind === "track" ? [member.placement] : []));
  }

  get trains(): ReadonlyArray<ConsistHandle> {
    return this.picked.flatMap((member) => (member.kind === "train" ? [member.train] : []));
  }

  get acting(): ReadonlyArray<SelectionMember> {
    return this.picked.map(actingMember);
  }

  get child(): Extract<SelectionMember, { readonly kind: "child" }> | null {
    const [only, second] = this.picked;
    return only?.kind === "child" && !second ? only : null;
  }

  get vehicles(): ReadonlyArray<{ readonly train: ConsistHandle; readonly member: number }> {
    return this.picked.flatMap((member) => (member.kind === "vehicle" ? [member] : []));
  }

  get vehicle(): { readonly train: ConsistHandle; readonly member: number } | null {
    const [only, second] = this.picked;
    return only?.kind === "vehicle" && !second ? only : null;
  }

  get rememberedPivot(): LatticePoint | null {
    return this.pivot;
  }

  get movable(): boolean {
    return isMovable(this.picked);
  }

  has(member: SelectionMember): boolean {
    return this.pickedSet().has(member);
  }

  replace(members: ReadonlyArray<SelectionMember>, pivot: LatticePoint | null): void {
    const seen = new MemberSet();
    const unique = members.filter((member) => seen.add(member));
    const alone = unique.findLast((member) => member.kind === "vehicle" || member.kind === "child");
    this.picked = alone ? [alone] : unique;
    this.pivot = pivot;
  }

  toggle(member: SelectionMember, together: ReadonlyArray<SelectionMember> = [member]): void {
    this.replace(
      this.has(member)
        ? membersWithout(this.picked, together)
        : [
            ...this.picked.filter((picked) => picked.kind !== "vehicle" && picked.kind !== "child"),
            ...together,
          ],
      null,
    );
  }

  swap(
    previous: PlacedModel,
    next: PlacedModel,
    nodeOf: (node: number) => number = (node) => node,
  ): boolean {
    const held = (member: SelectionMember): boolean =>
      (member.kind === "model" || member.kind === "child") && member.model === previous;
    if (!this.picked.some(held)) return false;
    this.picked = this.picked.map((member) => {
      if (!held(member)) return member;
      return member.kind === "child"
        ? { kind: "child", model: next, node: nodeOf(member.node) }
        : { kind: "model", model: next };
    });
    return true;
  }

  dropRemoved(): boolean {
    const live = this.picked.filter(isLive);
    if (live.length === this.picked.length) return false;
    this.replace(live, null);
    return true;
  }

  followTrackChange(change: TrackChange): boolean {
    if (change.lift.length + change.lay.length === 0) return false;
    if (sameIndices(change.lift, change.lay)) {
      const lifted = new Set(change.lift.map((at) => at.index));
      return this.pieces.some((placement) => lifted.has(placement));
    }
    let changed = false;
    const followed = this.picked.flatMap((member): SelectionMember[] => {
      if (member.kind !== "track") return [member];
      const placement = placementThrough(member.placement, change);
      if (placement !== member.placement) changed = true;
      return placement === null ? [] : [{ kind: "track", placement }];
    });
    if (!changed) return false;
    this.replace(followed, null);
    return true;
  }

  turnPivot(views: SelectionViews): LatticePoint | null {
    return this.pivotWithin(() => unionBox(this.boxes(views)));
  }

  boxes(views: SelectionViews): ReadonlyArray<WorldBox> {
    return boxesOf(this.picked, views);
  }

  view(views: SelectionViews): SelectionView | null {
    const members = itemViewsOf(this.picked, views);
    const primary = members.at(-1);
    if (!primary) return null;
    const box = unionBox(members.map((member) => member.box));
    const pivot = this.pivotWithin(() => box);
    const grouping = views.grouping(this.picked);
    return {
      primary,
      members,
      box,
      tally: tallyOf(this.picked),
      ...grouping,
      movable: isMovable(this.picked),
      pivotStuds: pivot && { x: pivot.x / STUD_LDU + 0, z: pivot.z / STUD_LDU + 0 },
      labels: views.labels(this.picked, grouping),
      layer: views.layer(this.picked),
      size: selectionSize(this.picked, members, box, views),
    };
  }

  private pickedSet(): MemberSet {
    const known = this.setOf.get(this.picked);
    if (known) return known;
    const made = new MemberSet(this.picked);
    this.setOf.set(this.picked, made);
    return made;
  }

  private pivotWithin(box: () => WorldBox): LatticePoint | null {
    const [only, second] = this.picked;
    if (!only || !this.movable) return null;
    if (this.pivot) return this.pivot;
    if ((only.kind === "model" || only.kind === "child") && !second) {
      return { x: only.model.handle.x, z: only.model.handle.z };
    }
    return latticeCentre(box());
  }
}
