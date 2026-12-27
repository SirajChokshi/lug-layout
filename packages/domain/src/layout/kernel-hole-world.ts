import {
  PLATE_SIXTEENTHS,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  rot90Cos,
  rot90Sin,
  type Rot90,
} from "@brr/math";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import type { LatticePose, SnapWindow } from "../connect/candidate-poses.ts";
import type {
  FaceColumns,
  KernelHeldPins,
  KernelProposals,
  KernelRegion,
  KernelShapes,
  LayoutKernel,
} from "../layout-kernel.ts";
import { StalePlacements } from "./stale-placements.ts";

const VECTOR_INTS = 3;
const SMALL_INTEGER_LIMIT = 2 ** 30;
export const HELD_PLACEMENT = SMALL_INTEGER_LIMIT - 1;
export const GROUP_HELD = 0xffffffff;
const GROUP_FRAME = GROUP_HELD - 1;
const GROUP_MEMBERS_TOP = GROUP_HELD - 2;
const GROUP_MEMBERS = 1 << 16;
const TURNS = 4;
const BOX_ENDS = 2;
const AXIS_FREE = COMPILER_WIRE.free.axis;
const ORIGIN_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const ORIGIN_BOX: LocalBox = { min: [0, 0, 0], max: [0, 0, 0] };
const NO_PLACEMENTS: ReadonlySet<number> = new Set();

export interface IHoleWorld {
  insert(placement: number, model: FaceColumns, pose: LatticePose): void;
  remove(placement: number): void;
  clear(): void;
  withhold(placements: ReadonlySet<number>): void;
  release(): void;
  count(model: FaceColumns, pose: LatticePose, moving: number | null): number;
  heldPins(model: FaceColumns, pose: LatticePose, moving: number | null): KernelHeldPins | null;
  heldPinsAcross(
    model: FaceColumns,
    window: SnapWindow,
    moving: number | null,
  ): KernelHeldPins | null;
}

interface Placed {
  readonly model: FaceColumns;
  readonly pose: LatticePose;
}

export interface CarriedModel {
  readonly model: FaceColumns;
  readonly pose: LatticePose;
}

interface LocalBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

function localBox(model: FaceColumns): LocalBox | null {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < model.count; i++) {
    if ((model.axis[i] ?? AXIS_FREE) === AXIS_FREE) continue;
    for (let k = 0; k < VECTOR_INTS; k++) {
      const at = model.origin[i * VECTOR_INTS + k] ?? 0;
      min[k] = Math.min(min[k] ?? 0, at);
      max[k] = Math.max(max[k] ?? 0, at);
    }
  }
  if (!Number.isFinite(min[0])) return null;
  return {
    min: [min[0] ?? 0, min[1] ?? 0, min[2] ?? 0],
    max: [max[0] ?? 0, max[1] ?? 0, max[2] ?? 0],
  };
}

interface WidenedRegion extends KernelRegion {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
}

interface HeldQuery {
  placement: number;
  part: number;
  pose: LatticePose;
}

function emptyRegion(): WidenedRegion {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

function clearRegion(region: WidenedRegion): void {
  region.min[0] = Infinity;
  region.min[1] = Infinity;
  region.min[2] = Infinity;
  region.max[0] = -Infinity;
  region.max[1] = -Infinity;
  region.max[2] = -Infinity;
}

function widenAround(
  region: WidenedRegion,
  box: LocalBox,
  x: number,
  z: number,
  yPlates: number,
  rot: number,
): void {
  const turn = rot as Rot90;
  const cos = rot90Cos(turn);
  const sin = rot90Sin(turn);
  const margin = COMPILER_WIRE.units.nearMarginSixteenths;
  const dx = x * SIXTEENTHS_PER_LDU;
  const dz = z * SIXTEENTHS_PER_LDU;
  const dy = yPlates * PLATE_SIXTEENTHS;
  for (let i = 0; i < BOX_ENDS; i++) {
    const across = i === 0 ? box.min[0] : box.max[0];
    for (let j = 0; j < BOX_ENDS; j++) {
      const along = j === 0 ? box.min[2] : box.max[2];
      const worldX = cos * across + sin * along + dx;
      const worldZ = cos * along - sin * across + dz;
      region.min[0] = Math.min(region.min[0], worldX - margin);
      region.max[0] = Math.max(region.max[0], worldX + margin);
      region.min[2] = Math.min(region.min[2], worldZ - margin);
      region.max[2] = Math.max(region.max[2], worldZ + margin);
    }
  }
  region.min[1] = Math.min(region.min[1], box.min[1] + dy - margin);
  region.max[1] = Math.max(region.max[1], box.max[1] + dy + margin);
}

function meets(region: KernelRegion, other: KernelRegion): boolean {
  for (let k = 0; k < VECTOR_INTS; k++) {
    if ((region.min[k] ?? 0) > (other.max[k] ?? 0) || (region.max[k] ?? 0) < (other.min[k] ?? 0)) {
      return false;
    }
  }
  return true;
}

const released = new FinalizationRegistry<{
  readonly kernel: LayoutKernel;
  readonly part: number;
}>(({ kernel, part }) => {
  if (kernel.answers()) kernel.partUnload(part);
});

export class KernelHoleWorld implements IHoleWorld {
  private active = false;
  private readonly keys = new WeakMap<FaceColumns, number>();
  private readonly boxes = new WeakMap<FaceColumns, LocalBox | null>();
  private nextKey = 1;
  private readonly placed = new Map<number, Placed>();
  private readonly mirrored = new Map<number, Placed>();
  private readonly stale = new StalePlacements();
  private readonly staleRegion = emptyRegion();
  private readonly shownRegion = emptyRegion();
  private withheld = NO_PLACEMENTS;
  private readonly lifted: number[] = [];
  private liftedCount = 0;
  private liftedSlot = new Int32Array(0);
  private liftingNear: KernelRegion = this.staleRegion;
  private readonly near = emptyRegion();
  private readonly held: HeldQuery = { placement: HELD_PLACEMENT, part: 0, pose: ORIGIN_POSE };
  private readonly pinsHeld = { placement: HELD_PLACEMENT, part: 0, near: this.near };
  private group: {
    readonly anchor: CarriedModel;
    readonly members: ReadonlyArray<CarriedModel>;
    staged: boolean;
  } | null = null;

  private shapes: KernelShapes | null = null;

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly columns: (model: FaceColumns) => FaceColumns,
  ) {}

  mirror(shapes: KernelShapes): void {
    this.shapes = shapes;
  }

  open(pins: ReadonlyArray<FaceColumns>): ReadonlyArray<number | null> {
    const keys = pins.map((pin) => this.load(pin));
    this.active = true;
    for (const placement of this.placed.keys()) this.markStale(placement);
    return keys;
  }

  insert(placement: number, model: FaceColumns, pose: LatticePose): void {
    if (!Number.isInteger(placement) || placement < 0 || placement >= HELD_PLACEMENT) {
      throw new RangeError(
        `placement ${placement} isn't a hole world id, a whole number from 0 to ${HELD_PLACEMENT - 1}`,
      );
    }
    this.placed.set(placement, { model, pose });
    this.markStale(placement);
  }

  remove(placement: number): void {
    this.markStale(placement);
    this.placed.delete(placement);
  }

  clear(): void {
    this.uncarry();
    for (const placement of this.placed.keys()) this.markStale(placement);
    this.placed.clear();
  }

  carry(anchor: CarriedModel, members: ReadonlyArray<CarriedModel>): void {
    this.uncarry();
    this.group = { anchor, members: members.slice(0, GROUP_MEMBERS), staged: false };
  }

  uncarry(): void {
    const group = this.group;
    if (group?.staged) {
      this.kernel.unplacePart(GROUP_FRAME);
      for (let index = 0; index < group.members.length; index++) {
        this.kernel.unplacePart(GROUP_MEMBERS_TOP - index);
      }
    }
    this.group = null;
  }

  carried(model: FaceColumns): boolean {
    const group = this.group;
    if (group === null || group.anchor.model !== model) return false;
    if (group.staged) return true;
    const anchor = this.keyOf(group.anchor.model);
    if (anchor === null) return false;
    const keys = group.members.map(({ model: member }) => this.keyOf(member));
    if (keys.some((key) => key === null)) return false;
    group.staged = true;
    this.kernel.placePart(GROUP_FRAME, anchor, group.anchor.pose);
    group.members.forEach(({ pose }, index) => {
      const key = keys[index];
      if (key !== null && key !== undefined) {
        this.kernel.placePart(GROUP_MEMBERS_TOP - index, key, pose);
      }
    });
    return true;
  }

  withhold(placements: ReadonlySet<number>): void {
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    this.withheld = placements;
  }

  release(): void {
    this.withheld = NO_PLACEMENTS;
  }

  private markStale(placement: number): void {
    this.fileStale(placement, this.placed.get(placement));
    this.fileStale(placement, this.mirrored.get(placement));
  }

  private fileStale(placement: number, shown: Placed | undefined): void {
    if (!shown) return;
    const box = this.boxOf(shown.model);
    if (!box) return;
    const region = this.staleRegion;
    clearRegion(region);
    widenAround(region, box, shown.pose.x, shown.pose.z, shown.pose.yPlates, shown.pose.rot);
    this.stale.file(placement, region);
  }

  count(model: FaceColumns, pose: LatticePose, moving: number | null): number {
    const box = this.heldBox(model);
    if (!this.active || box === null) return 0;
    const grouped = this.carried(model);
    const near = this.nearAround(box, pose, grouped);
    this.flush(near);
    const part = this.keyOf(model);
    if (part === null) return 0;
    const count = this.kernel.countHeld(
      this.heldQuery(grouped ? GROUP_HELD : (moving ?? HELD_PLACEMENT), part, pose),
      near,
    );
    return count === "unknown-part" ? 0 : count;
  }

  heldPins(model: FaceColumns, pose: LatticePose, moving: number | null): KernelHeldPins | null {
    const box = this.heldBox(model);
    if (!this.active || box === null) return null;
    const grouped = this.carried(model);
    this.flush(this.nearAround(box, pose, grouped));
    const part = this.keyOf(model);
    if (part === null) return null;
    this.pinsHeld.placement = grouped ? GROUP_HELD : (moving ?? HELD_PLACEMENT);
    this.pinsHeld.part = part;
    return this.pinsHeld;
  }

  heldPinsAcross(
    model: FaceColumns,
    window: SnapWindow,
    moving: number | null,
  ): KernelHeldPins | null {
    const box = this.heldBox(model);
    if (!this.active || box === null) return null;
    const grouped = this.carried(model);
    const near = this.near;
    clearRegion(near);
    const across = this.across;
    across.x = window.x;
    across.z = window.z;
    across.yPlates = window.yPlates;
    for (let turn = 0; turn < window.turns; turn++) {
      across.rot = (window.rot + turn) % TURNS;
      widenAround(near, box, across.x, across.z, across.yPlates, across.rot);
      if (grouped) this.widenForGroup(near, across);
    }
    const sideways = window.cells * STUD_LDU * SIXTEENTHS_PER_LDU;
    const upright = window.plates * PLATE_SIXTEENTHS;
    near.min[0] -= sideways;
    near.max[0] += sideways;
    near.min[1] -= upright;
    near.max[1] += upright;
    near.min[2] -= sideways;
    near.max[2] += sideways;
    this.flush(near);
    const part = this.keyOf(model);
    if (part === null) return null;
    this.pinsHeld.placement = grouped ? GROUP_HELD : (moving ?? HELD_PLACEMENT);
    this.pinsHeld.part = part;
    return this.pinsHeld;
  }

  builtStudsUp(model: FaceColumns): boolean | null {
    if (!this.active) return null;
    const part = this.keyOf(model);
    if (part === null) return null;
    const studsUp = this.kernel.builtStudsUp(part);
    return studsUp === "unknown-part" ? null : studsUp;
  }

  tip(model: FaceColumns, onto: number, at: Float64Array): number | null {
    const box = this.boxOf(model);
    if (!this.active || this.withheld.size > 0 || !this.placed.has(onto) || box === null) {
      return null;
    }
    const reach =
      Math.max(
        Math.abs(box.min[0]),
        Math.abs(box.min[1]),
        Math.abs(box.min[2]),
        Math.abs(box.max[0]),
        Math.abs(box.max[1]),
        Math.abs(box.max[2]),
      ) + COMPILER_WIRE.units.nearMarginSixteenths;
    const near = this.near;
    for (let k = 0; k < 3; k++) {
      const centre = Math.round((at[k] ?? 0) * SIXTEENTHS_PER_LDU);
      near.min[k] = centre - reach;
      near.max[k] = centre + reach;
    }
    this.flush(near);
    const part = this.keyOf(model);
    if (part === null) return null;
    const tip = this.kernel.tipHeld(part, onto, near);
    return tip === "unknown-part" || tip === null ? null : tip;
  }

  proposals(model: FaceColumns, pose: LatticePose): KernelProposals | null {
    const box = this.heldBox(model);
    if (!this.active || box === null) return null;
    const grouped = this.carried(model);
    const near = this.nearAround(box, pose, grouped);
    this.flush(near);
    const part = this.keyOf(model);
    if (part === null) return null;
    const proposals = this.kernel.proposeHeld(
      this.heldQuery(grouped ? GROUP_HELD : HELD_PLACEMENT, part, pose),
      near,
    );
    return proposals === "unknown-part" ? null : proposals;
  }

  private readonly across = { x: 0, z: 0, yPlates: 0, rot: 0 };

  private heldBox(model: FaceColumns): LocalBox | null {
    const box = this.boxOf(model);
    if (box !== null || !this.carried(model)) return box;
    return ORIGIN_BOX;
  }

  private nearAround(box: LocalBox, pose: LatticePose, grouped: boolean): KernelRegion {
    const near = this.near;
    clearRegion(near);
    widenAround(near, box, pose.x, pose.z, pose.yPlates, pose.rot);
    if (grouped) this.widenForGroup(near, pose);
    return near;
  }

  private widenForGroup(near: WidenedRegion, pose: LatticePose): void {
    const group = this.group;
    if (!group) return;
    const back = ((TURNS - group.anchor.pose.rot) % TURNS) as Rot90;
    const turn = ((pose.rot + back) % TURNS) as Rot90;
    for (const { model, pose: member } of group.members) {
      const box = this.boxOf(model);
      if (!box) continue;
      const dx = member.x - group.anchor.pose.x;
      const dz = member.z - group.anchor.pose.z;
      widenAround(
        near,
        box,
        pose.x + rot90Cos(turn) * dx + rot90Sin(turn) * dz,
        pose.z - rot90Sin(turn) * dx + rot90Cos(turn) * dz,
        pose.yPlates + member.yPlates - group.anchor.pose.yPlates,
        (member.rot + turn) % TURNS,
      );
    }
  }

  private heldQuery(placement: number, part: number, pose: LatticePose): HeldQuery {
    const held = this.held;
    held.placement = placement;
    held.part = part;
    held.pose = pose;
    return held;
  }

  private boxOf(model: FaceColumns): LocalBox | null {
    if (this.boxes.has(model)) return this.boxes.get(model) ?? null;
    const box = localBox(this.columns(model));
    this.boxes.set(model, box);
    return box;
  }

  private flush(near: KernelRegion): void {
    this.placeReleased();
    if (this.stale.size > 0) {
      const taken = this.stale.take(near);
      for (let k = 0; k < taken.length; k++) this.refresh(taken[k] ?? 0);
    }
    if (this.withheld.size === 0) return;
    this.liftingNear = near;
    this.withheld.forEach(this.liftShownNear);
  }

  private refresh(placement: number): void {
    const wanted = this.placed.get(placement);
    const shown = this.mirrored.get(placement);
    if (wanted === shown) return;
    if (shown) {
      if (this.isLifted(placement)) this.unlift(placement);
      else this.kernel.unplacePart(placement);
      this.mirrored.delete(placement);
    }
    if (!wanted) return;
    const key = this.keyOf(wanted.model);
    if (key !== null && this.kernel.placePart(placement, key, wanted.pose) === "placed") {
      this.mirrored.set(placement, wanted);
    }
  }

  private placeReleased(): void {
    let kept = 0;
    for (let k = 0; k < this.liftedCount; k++) {
      const placement = this.lifted[k] ?? 0;
      if (this.withheld.has(placement)) {
        this.lifted[kept] = placement;
        this.liftedSlot[placement] = ++kept;
        continue;
      }
      this.liftedSlot[placement] = 0;
      const shown = this.mirrored.get(placement);
      const key = shown ? this.keys.get(shown.model) : undefined;
      if (
        !shown ||
        key === undefined ||
        this.kernel.placePart(placement, key, shown.pose) !== "placed"
      ) {
        this.mirrored.delete(placement);
        this.markStale(placement);
      }
    }
    this.liftedCount = kept;
  }

  private readonly liftShownNear = (placement: number): void => {
    const shown = this.mirrored.get(placement);
    if (!shown || this.isLifted(placement)) return;
    const box = this.boxOf(shown.model);
    if (!box) return;
    const region = this.shownRegion;
    clearRegion(region);
    widenAround(region, box, shown.pose.x, shown.pose.z, shown.pose.yPlates, shown.pose.rot);
    if (!meets(region, this.liftingNear)) return;
    this.kernel.unplacePart(placement);
    this.lift(placement);
  };

  private isLifted(placement: number): boolean {
    return (this.liftedSlot[placement] ?? 0) !== 0;
  }

  private lift(placement: number): void {
    if (placement >= this.liftedSlot.length) {
      const grown = new Int32Array(Math.max(placement + 1, this.liftedSlot.length * 2));
      grown.set(this.liftedSlot);
      this.liftedSlot = grown;
    }
    this.lifted[this.liftedCount] = placement;
    this.liftedSlot[placement] = ++this.liftedCount;
  }

  private unlift(placement: number): void {
    const at = (this.liftedSlot[placement] ?? 0) - 1;
    const last = this.lifted[--this.liftedCount] ?? 0;
    this.lifted[at] = last;
    this.liftedSlot[last] = at + 1;
    this.liftedSlot[placement] = 0;
  }

  private keyOf(model: FaceColumns): number | null {
    const known = this.keys.get(model);
    if (known !== undefined) return known;
    const key = this.load(model);
    if (key === null) return null;
    this.keys.set(model, key);
    released.register(model, { kernel: this.kernel, part: key });
    return key;
  }

  private load(model: FaceColumns): number | null {
    const shapes = this.shapes;
    if (shapes === null) throw new Error("the hole world mirrors no snap shapes yet");
    const key = this.nextKey++;
    return this.kernel.partLoad(key, this.columns(model), shapes).kind === "loaded" ? key : null;
  }
}
