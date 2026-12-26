import {
  LIBRARY_PART_CATALOG,
  PART_BUNDLE_LOADER,
  type ILibraryPartCatalog,
  type IPartBundleLoader,
  type PartConnectors,
} from "@brr/catalog";
import {
  AXIS_FREE,
  ConnectorTable,
  axisDimension,
  type FaceColumns,
  type KernelCompletion,
  type KernelHeldPins,
  type KernelJoin,
  type KernelProposals,
  type KernelRegion,
  type LatticePose,
  type LayoutKernel,
  type SnapShapes,
  type SnapWindow,
  hasTechnicHole,
  type TechnicSet,
} from "@brr/domain";
import {
  PLATE_LDU,
  PLATE_SIXTEENTHS,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  rot90Cos,
  rot90Sin,
  type Rot90,
} from "@brr/math";
import type { BundleLod } from "@brr/schema/bundle";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { ILayoutKernelLoader } from "../layout/layout-kernel-loader.ts";
import { LAYOUT_KERNEL_LOADER, PLACEABLE_CATALOG, SNAP_SHAPES, WORLD_SESSION } from "../tokens.ts";
import { errorText } from "./error-text.ts";
import { exactLdu, orientationOfIndex, partFrameLine } from "./part-frame-reference.ts";
import { inventoryCounts, producedColors } from "./produced-colors.ts";
import { StalePlacements } from "./stale-placements.ts";
import type { IWorldSession, ModelFileInput } from "./world-session.ts";

const POS_Y = 2;
const ORIENTATIONS = 24;
const UPRIGHT = Array.from(
  { length: ORIENTATIONS },
  (_, index) => orientationOfIndex(index).yImage === POS_Y,
);
const PIN_PARTS_LOD: BundleLod = "standard";
const PINS_PLUGIN = "pins";
const LDRAW_PART_PREFIX = "ldraw:";
const VECTOR_INTS = 3;
const SMALL_INTEGER_LIMIT = 2 ** 30;
const HELD_PLACEMENT = SMALL_INTEGER_LIMIT - 1;
const GROUP_HELD = 0xffffffff;
const GROUP_FRAME = GROUP_HELD - 1;
const GROUP_MEMBERS_TOP = GROUP_FRAME - 1;
const GROUP_MEMBERS = 1 << 16;
const TURNS = 4;
const POOL_SLICE_MS = 8;
const BOX_ENDS = 2;
const ORIGIN_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const ORIGIN_BOX: LocalBox = { min: [0, 0, 0], max: [0, 0, 0] };

export interface PinPart {
  readonly part: string;
  readonly title: string;
  readonly color: number;
  readonly inventoryLines: number;
}

export interface PinChoice {
  readonly pin: PinPart;
  readonly completion: KernelCompletion;
}

export interface HolePair {
  readonly partner: number;
  readonly joins: readonly [KernelJoin, KernelJoin];
  readonly choices: ReadonlyArray<PinChoice>;
}

export interface PinPlacement {
  readonly key: string;
  readonly pin: PinPart;
  readonly file: ModelFileInput;
  readonly origin: ReadonlyArray<number>;
}

export type StudsChecked = (item: string) => Promise<void>;

export type PinRef =
  | { readonly kind: "ready"; readonly refId: number }
  | { readonly kind: "pending" }
  | { readonly kind: "refused" };

const PENDING: PinRef = { kind: "pending" };
const REFUSED: PinRef = { kind: "refused" };
const NO_PAIRS: ReadonlyArray<HolePair> = [];
const NO_PLACEMENTS: ReadonlySet<number> = new Set();

export interface IHoleWorld {
  carry(anchor: CarriedModel, members: ReadonlyArray<CarriedModel>): void;
  uncarry(): void;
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

export interface IHolePins extends IHoleWorld {
  start(): Promise<boolean>;
  builtStudsUp(model: FaceColumns): boolean;
  tip(model: FaceColumns, onto: number, at: Float64Array): number | null;
  startingFor(technic: TechnicSet): boolean;
  pairs(model: FaceColumns, pose: LatticePose): ReadonlyArray<HolePair>;
  placement(choice: PinChoice): PinPlacement;
  ref(placement: PinPlacement): PinRef;
  retryUnreached(): boolean;
  prepare(placements: ReadonlyArray<PinPlacement>, studsChecked: StudsChecked): Promise<void>;
}

interface Placed {
  readonly model: FaceColumns;
  readonly pose: LatticePose;
}

function slicedPauses(): () => Promise<void> {
  let sliceStarted = performance.now();
  return async () => {
    if (performance.now() - sliceStarted < POOL_SLICE_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    sliceStarted = performance.now();
  };
}

function collinear(columns: PartConnectors): boolean {
  if (columns.count === 0 || columns.freeFace.length > 0) return false;
  const first = columns.axis[0] ?? AXIS_FREE;
  if (first === AXIS_FREE) return false;
  const dimension = axisDimension(first);
  for (let c = 0; c < columns.count; c++) {
    const axis = columns.axis[c] ?? AXIS_FREE;
    if (axis === AXIS_FREE || axisDimension(axis) !== dimension) return false;
    for (let side = 1; side < VECTOR_INTS; side++) {
      const across = (dimension + side) % VECTOR_INTS;
      if (columns.origin[c * VECTOR_INTS + across] !== columns.origin[across]) return false;
    }
  }
  return true;
}

function compareRank(a: KernelCompletion, b: KernelCompletion): number {
  for (let k = 0; k < a.rank.length; k++) {
    const order = (a.rank[k] ?? 0) - (b.rank[k] ?? 0);
    if (order !== 0) return order;
  }
  return 0;
}

function mostInventoried(a: PinChoice, b: PinChoice): number {
  return b.pin.inventoryLines - a.pin.inventoryLines;
}

function byId(a: PinChoice, b: PinChoice): number {
  return a.pin.part < b.pin.part ? -1 : a.pin.part > b.pin.part ? 1 : 0;
}

function heldSide(placement: number, held: number): boolean {
  return (
    placement === held ||
    (held === GROUP_HELD &&
      placement <= GROUP_MEMBERS_TOP &&
      placement > GROUP_MEMBERS_TOP - GROUP_MEMBERS)
  );
}

function joinedHeld(joins: readonly [KernelJoin, KernelJoin], held: number): number | null {
  const [first, second] = joins;
  const firstHeld = heldSide(first[0], held);
  const secondHeld = heldSide(second[0], held);
  if (firstHeld === secondHeld) return null;
  return firstHeld ? second[0] : first[0];
}

export interface CarriedModel {
  readonly model: FaceColumns;
  readonly pose: LatticePose;
}

interface MutablePair {
  readonly partner: number;
  readonly joins: readonly [KernelJoin, KernelJoin];
  readonly choices: PinChoice[];
}

function pairKey(joins: readonly [KernelJoin, KernelJoin]): string {
  return joins.map(([placement, connector]) => `${placement}:${connector}`).join(" ");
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

function widenBy(region: WidenedRegion, sideways: number, upright: number): void {
  region.min[0] -= sideways;
  region.max[0] += sideways;
  region.min[1] -= upright;
  region.max[1] += upright;
  region.min[2] -= sideways;
  region.max[2] += sideways;
}

function meets(region: KernelRegion, other: KernelRegion): boolean {
  for (let k = 0; k < VECTOR_INTS; k++) {
    if ((region.min[k] ?? 0) > (other.max[k] ?? 0) || (region.max[k] ?? 0) < (other.min[k] ?? 0)) {
      return false;
    }
  }
  return true;
}

export function pinPlacement({ pin, completion }: PinChoice): PinPlacement {
  const { xImage, yImage } = orientationOfIndex(completion.orientation);
  const frame = { xImage, yImage, offset: completion.offset };
  const number = pin.part.replace(LDRAW_PART_PREFIX, "");
  const shown = completion.offset.map(exactLdu).join(" ");
  const name = `${number} ${pin.title} turned ${completion.orientation} at ${shown}.ldr`;
  const line = partFrameLine(pin.color, `${number}.dat`, frame);
  const text = [`0 ${pin.title}`, `0 Name: ${name}`, "0 Author: Brick Railroad", line, ""];
  const { pose, offset } = completion;
  return {
    key: `${pin.part}@${pin.color} ${completion.orientation} ${offset.join(",")}`,
    pin,
    file: { name, bytes: new TextEncoder().encode(text.join("\n")) },
    origin: [
      pose.x * SIXTEENTHS_PER_LDU + offset[0],
      pose.yPlates * PLATE_SIXTEENTHS + offset[1],
      pose.z * SIXTEENTHS_PER_LDU + offset[2],
    ],
  };
}

const released = new FinalizationRegistry<{
  readonly kernel: LayoutKernel;
  readonly part: number;
}>(({ kernel, part }) => kernel.partUnload(part));

@injectable()
export class HolePins implements IHolePins {
  private kernel: LayoutKernel | null = null;
  private placedVersion = 0;
  private readonly studsUp = new WeakMap<FaceColumns, boolean>();
  private tipKernel: LayoutKernel | null = null;
  private tipModel: FaceColumns | null = null;
  private tipOnto = -1;
  private tipVersion = -1;
  private tipAnswer: number | null = null;
  private readonly tipCell = [0, 0, 0];
  private opening: Promise<boolean> | null = null;
  private loadingModule = false;
  private measuringPool = false;
  private readonly keys = new WeakMap<FaceColumns, number>();
  private readonly boxes = new WeakMap<FaceColumns, LocalBox | null>();
  private nextKey = 1;
  private readonly pins = new Map<number, PinPart>();
  private readonly placed = new Map<number, Placed>();
  private readonly mirrored = new Map<number, Placed>();
  private readonly stale = new StalePlacements();
  private readonly staleRegion = emptyRegion();
  private readonly shownRegion = emptyRegion();
  private withheld = NO_PLACEMENTS;
  private readonly lifted: number[] = [];
  private liftedCount = 0;
  private liftedSlot = new Int32Array(0);
  private liftingKernel: LayoutKernel | null = null;
  private liftingNear: KernelRegion = this.staleRegion;
  private readonly refs = new Map<string, number>();
  private readonly pairsFound = new Map<string, MutablePair>();
  private readonly refused = new Set<string>();
  private readonly unreached = new Set<string>();
  private readonly preparing = new Map<string, Promise<void>>();
  private readonly near = emptyRegion();
  private readonly held: HeldQuery = { placement: HELD_PLACEMENT, part: 0, pose: ORIGIN_POSE };
  private readonly pinsHeld = { placement: HELD_PLACEMENT, part: 0, near: this.near };
  private group: {
    readonly anchor: CarriedModel;
    readonly members: ReadonlyArray<CarriedModel>;
    staged: LayoutKernel | null;
  } | null = null;
  private carrying = false;

  constructor(
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(LIBRARY_PART_CATALOG) private readonly library: ILibraryPartCatalog,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(LAYOUT_KERNEL_LOADER) private readonly kernels: ILayoutKernelLoader,
  ) {}

  start(): Promise<boolean> {
    this.opening ??= this.open().catch((error: unknown) => {
      this.opening = null;
      throw error;
    });
    return this.opening;
  }

  startingFor(technic: TechnicSet): boolean {
    return (this.loadingModule || this.measuringPool) && hasTechnicHole(technic);
  }

  carry(anchor: CarriedModel, members: ReadonlyArray<CarriedModel>): void {
    const known = this.group;
    if (known?.anchor.model !== anchor.model || known.members !== members) {
      this.unstage();
      this.group = { anchor, members: members.slice(0, GROUP_MEMBERS), staged: null };
    }
    this.carrying = true;
  }

  uncarry(): void {
    this.carrying = false;
    this.unstage();
  }

  private groupFor(model: FaceColumns): boolean {
    return this.carrying && this.group !== null && this.group.anchor.model === model;
  }

  private stage(kernel: LayoutKernel): boolean {
    const group = this.group;
    if (!group) return false;
    if (group.staged === kernel) return true;
    this.unstage();
    const anchor = this.keyOf(kernel, group.anchor.model);
    if (anchor === null) return false;
    const keys = group.members.map(({ model }) => this.keyOf(kernel, model));
    if (keys.some((key) => key === null)) return false;
    group.staged = kernel;
    kernel.placePart(GROUP_FRAME, anchor, group.anchor.pose);
    group.members.forEach(({ pose }, index) => {
      const key = keys[index];
      if (key !== null && key !== undefined) kernel.placePart(GROUP_MEMBERS_TOP - index, key, pose);
    });
    return true;
  }

  private unstage(): void {
    const group = this.group;
    const kernel = group?.staged;
    if (!group || !kernel) return;
    kernel.unplacePart(GROUP_FRAME);
    for (let index = 0; index < group.members.length; index++) {
      kernel.unplacePart(GROUP_MEMBERS_TOP - index);
    }
    group.staged = null;
  }

  private widenForGroup(near: WidenedRegion, pose: LatticePose): void {
    const group = this.group;
    if (!group) return;
    const back = ((TURNS - group.anchor.pose.rot) % TURNS) as Rot90;
    const ahead = pose.rot;
    const turn = ((ahead + back) % TURNS) as Rot90;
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

  insert(placement: number, model: FaceColumns, pose: LatticePose): void {
    if (!Number.isInteger(placement) || placement < 0 || placement >= HELD_PLACEMENT) {
      throw new RangeError(
        `placement ${placement} isn't a hole world id, a whole number from 0 to ${HELD_PLACEMENT - 1}`,
      );
    }
    this.placed.set(placement, { model, pose });
    this.placedVersion++;
    this.markStale(placement);
  }

  remove(placement: number): void {
    this.markStale(placement);
    this.placed.delete(placement);
    this.placedVersion++;
  }

  clear(): void {
    this.unstage();
    this.group = null;
    this.carrying = false;
    for (const placement of this.placed.keys()) this.markStale(placement);
    this.placed.clear();
    this.placedVersion++;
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
    const kernel = this.kernel;
    const box = kernel ? this.heldBox(kernel, model) : null;
    if (!kernel || box === null) return 0;
    const grouped = this.groupFor(model) && this.stage(kernel);
    const near = this.nearAround(box, pose, grouped);
    this.flush(kernel, near);
    const part = this.keyOf(kernel, model);
    if (part === null) return 0;
    const count = kernel.countHeld(
      this.heldQuery(grouped ? GROUP_HELD : (moving ?? HELD_PLACEMENT), part, pose),
      near,
    );
    return count === "unknown-part" ? 0 : count;
  }

  heldPins(model: FaceColumns, pose: LatticePose, moving: number | null): KernelHeldPins | null {
    const kernel = this.kernel;
    const box = kernel ? this.heldBox(kernel, model) : null;
    if (!kernel || box === null) return null;
    const grouped = this.groupFor(model) && this.stage(kernel);
    this.flush(kernel, this.nearAround(box, pose, grouped));
    const part = this.keyOf(kernel, model);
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
    const kernel = this.kernel;
    const box = kernel ? this.heldBox(kernel, model) : null;
    if (!kernel || box === null) return null;
    const grouped = this.groupFor(model) && this.stage(kernel);
    const near = this.near;
    clearRegion(near);
    const across = { x: window.x, z: window.z, yPlates: window.yPlates, rot: 0 };
    for (let turn = 0; turn < window.turns; turn++) {
      across.rot = (window.rot + turn) % TURNS;
      widenAround(near, box, across.x, across.z, across.yPlates, across.rot);
      if (grouped) this.widenForGroup(near, across);
    }
    widenBy(near, window.cells * STUD_LDU * SIXTEENTHS_PER_LDU, window.plates * PLATE_SIXTEENTHS);
    this.flush(kernel, near);
    const part = this.keyOf(kernel, model);
    if (part === null) return null;
    this.pinsHeld.placement = grouped ? GROUP_HELD : (moving ?? HELD_PLACEMENT);
    this.pinsHeld.part = part;
    return this.pinsHeld;
  }

  private heldBox(kernel: LayoutKernel, model: FaceColumns): LocalBox | null {
    const box = this.boxOf(model);
    if (box !== null || !this.groupFor(model)) return box;
    return this.stage(kernel) ? ORIGIN_BOX : null;
  }

  private nearAround(box: LocalBox, pose: LatticePose, grouped: boolean): KernelRegion {
    const near = this.near;
    clearRegion(near);
    widenAround(near, box, pose.x, pose.z, pose.yPlates, pose.rot);
    if (grouped) this.widenForGroup(near, pose);
    return near;
  }

  private heldQuery(placement: number, part: number, pose: LatticePose): HeldQuery {
    const held = this.held;
    held.placement = placement;
    held.part = part;
    held.pose = pose;
    return held;
  }

  builtStudsUp(model: FaceColumns): boolean {
    const known = this.studsUp.get(model);
    if (known !== undefined) return known;
    const part = this.kernel ? this.keyOf(this.kernel, model) : null;
    if (!this.kernel || part === null) return true;
    const studsUp = this.kernel.builtStudsUp(part) !== false;
    this.studsUp.set(model, studsUp);
    return studsUp;
  }

  tip(model: FaceColumns, onto: number, at: Float64Array): number | null {
    const kernel = this.kernel;
    if (!kernel || this.withheld.size > 0) return null;
    const cellX = Math.floor((at[0] ?? 0) / STUD_LDU);
    const cellY = Math.floor((at[1] ?? 0) / PLATE_LDU);
    const cellZ = Math.floor((at[2] ?? 0) / STUD_LDU);
    if (
      kernel === this.tipKernel &&
      model === this.tipModel &&
      onto === this.tipOnto &&
      this.placedVersion === this.tipVersion &&
      cellX === this.tipCell[0] &&
      cellY === this.tipCell[1] &&
      cellZ === this.tipCell[2]
    ) {
      return this.tipAnswer;
    }
    this.tipKernel = kernel;
    this.tipModel = model;
    this.tipOnto = onto;
    this.tipVersion = this.placedVersion;
    this.tipCell[0] = cellX;
    this.tipCell[1] = cellY;
    this.tipCell[2] = cellZ;
    this.tipAnswer = this.askTip(kernel, model, onto, at);
    return this.tipAnswer;
  }

  private askTip(
    kernel: LayoutKernel,
    model: FaceColumns,
    onto: number,
    at: Float64Array,
  ): number | null {
    const box = this.boxOf(model);
    if (!this.placed.has(onto) || !box) return null;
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
    this.flush(kernel, near);
    const part = this.keyOf(kernel, model);
    if (part === null) return null;
    const tip = kernel.tipHeld(part, onto, near);
    if (tip === "unknown-part" || tip === null) return null;
    return UPRIGHT[tip] === true ? null : tip;
  }

  pairs(model: FaceColumns, pose: LatticePose): ReadonlyArray<HolePair> {
    const proposals = this.proposalsFor(model, pose, HELD_PLACEMENT);
    if (!proposals) return NO_PAIRS;
    const held = this.held.placement;
    const pairs = this.pairsFound;
    pairs.clear();
    const pairOf = (joins: readonly [KernelJoin, KernelJoin]): MutablePair | null => {
      const partner = joinedHeld(joins, held);
      if (partner === null) return null;
      const found = pairs.get(pairKey(joins)) ?? { partner, joins, choices: [] };
      pairs.set(pairKey(joins), found);
      return found;
    };
    for (const completion of proposals.completions) {
      const pin = this.pins.get(completion.part);
      const pair = pairOf(completion.joins);
      if (pin && pair) pair.choices.push({ pin, completion });
    }
    for (const joins of proposals.unmet) pairOf(joins);
    return [...pairs.values()].map(({ partner, joins, choices }) => ({
      partner,
      joins,
      choices: choices.toSorted(
        (a, b) => compareRank(a.completion, b.completion) || mostInventoried(a, b) || byId(a, b),
      ),
    }));
  }

  private proposalsFor(
    model: FaceColumns,
    pose: LatticePose,
    placement: number,
  ): KernelProposals | null {
    const kernel = this.kernel;
    const box = kernel ? this.heldBox(kernel, model) : null;
    if (!kernel || box === null) return null;
    const grouped = this.groupFor(model) && this.stage(kernel);
    const near = this.nearAround(box, pose, grouped);
    this.flush(kernel, near);
    const part = this.keyOf(kernel, model);
    if (part === null) return null;
    const proposals = kernel.proposeHeld(
      this.heldQuery(grouped ? GROUP_HELD : placement, part, pose),
      near,
    );
    return proposals === "unknown-part" ? null : proposals;
  }

  private boxOf(model: FaceColumns): LocalBox | null {
    if (this.boxes.has(model)) return this.boxes.get(model) ?? null;
    const box = localBox(model);
    this.boxes.set(model, box);
    return box;
  }

  placement(choice: PinChoice): PinPlacement {
    return pinPlacement(choice);
  }

  ref(placement: PinPlacement): PinRef {
    const refId = this.refs.get(placement.key);
    if (refId !== undefined) return { kind: "ready", refId };
    return this.unavailable(placement.key) ? REFUSED : PENDING;
  }

  retryUnreached(): boolean {
    if (this.unreached.size === 0) return false;
    this.unreached.clear();
    return true;
  }

  private unavailable(key: string): boolean {
    return this.refused.has(key) || this.unreached.has(key);
  }

  async prepare(
    placements: ReadonlyArray<PinPlacement>,
    studsChecked: StudsChecked,
  ): Promise<void> {
    const outcomes = await Promise.allSettled(
      placements.map((placement) => this.prepared(placement, studsChecked)),
    );
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed) throw failed.reason;
  }

  private async open(): Promise<boolean> {
    this.loadingModule = true;
    let kernel: LayoutKernel | null;
    try {
      kernel = await this.kernels.load();
    } finally {
      this.loadingModule = false;
    }
    if (!kernel || !kernel.plugins.some((plugin) => plugin.id === PINS_PLUGIN)) return false;
    this.measuringPool = true;
    try {
      const pool = await this.measurePool();
      const pause = slicedPauses();
      for (const { table, pin } of pool) {
        await pause();
        const key = this.load(kernel, table);
        if (key !== null) this.pins.set(key, pin);
      }
    } finally {
      this.measuringPool = false;
    }
    this.kernel = kernel;
    for (const placement of this.placed.keys()) this.markStale(placement);
    return true;
  }

  private flush(kernel: LayoutKernel, near: KernelRegion): void {
    this.placeReleased(kernel);
    if (this.stale.size > 0) {
      const taken = this.stale.take(near);
      for (let k = 0; k < taken.length; k++) this.refresh(kernel, taken[k] ?? 0);
    }
    if (this.withheld.size === 0) return;
    this.liftingKernel = kernel;
    this.liftingNear = near;
    this.withheld.forEach(this.liftShownNear);
    this.liftingKernel = null;
  }

  private refresh(kernel: LayoutKernel, placement: number): void {
    const wanted = this.placed.get(placement);
    const shown = this.mirrored.get(placement);
    if (wanted === shown) return;
    if (shown) {
      if (this.isLifted(placement)) this.unlift(placement);
      else kernel.unplacePart(placement);
      this.mirrored.delete(placement);
    }
    if (!wanted) return;
    const key = this.keyOf(kernel, wanted.model);
    if (key !== null && kernel.placePart(placement, key, wanted.pose) === "placed") {
      this.mirrored.set(placement, wanted);
    }
  }

  private placeReleased(kernel: LayoutKernel): void {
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
        kernel.placePart(placement, key, shown.pose) !== "placed"
      ) {
        this.mirrored.delete(placement);
        this.markStale(placement);
      }
    }
    this.liftedCount = kept;
  }

  private readonly liftShownNear = (placement: number): void => {
    const kernel = this.liftingKernel;
    const shown = this.mirrored.get(placement);
    if (!kernel || !shown || this.isLifted(placement)) return;
    const box = this.boxOf(shown.model);
    if (!box) return;
    const region = this.shownRegion;
    clearRegion(region);
    widenAround(region, box, shown.pose.x, shown.pose.z, shown.pose.yPlates, shown.pose.rot);
    if (!meets(region, this.liftingNear)) return;
    kernel.unplacePart(placement);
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

  private keyOf(kernel: LayoutKernel, model: FaceColumns): number | null {
    const known = this.keys.get(model);
    if (known !== undefined) return known;
    const key = this.load(kernel, model);
    if (key === null) return null;
    this.keys.set(model, key);
    released.register(model, { kernel, part: key });
    return key;
  }

  private load(kernel: LayoutKernel, model: FaceColumns): number | null {
    const key = this.nextKey++;
    return kernel.partLoad(key, model, this.shapes).kind === "loaded" ? key : null;
  }

  private prepared(placement: PinPlacement, studsChecked: StudsChecked): Promise<void> {
    if (this.refs.has(placement.key) || this.unavailable(placement.key)) return Promise.resolve();
    let preparing = this.preparing.get(placement.key);
    if (!preparing) {
      preparing = this.importPin(placement, studsChecked).finally(() =>
        this.preparing.delete(placement.key),
      );
      this.preparing.set(placement.key, preparing);
    }
    return preparing;
  }

  private async importPin(placement: PinPlacement, studsChecked: StudsChecked): Promise<void> {
    try {
      const added = await this.session.addModelFile(placement.file, "quiet");
      if (added.kind === "refused") {
        (added.retry === undefined ? this.refused : this.unreached).add(placement.key);
        return;
      }
      await studsChecked(added.item);
      const refId = this.catalog.itemRefId(added.item);
      if (refId === null) this.refused.add(placement.key);
      else this.refs.set(placement.key, refId);
    } catch (error: unknown) {
      this.refused.add(placement.key);
      throw new Error(`${placement.pin.title} can't be added: ${errorText(error)}`, {
        cause: error,
      });
    }
  }

  private async measurePool(): Promise<ReadonlyArray<{ table: ConnectorTable; pin: PinPart }>> {
    const [manifest, crosswalk, library] = await Promise.all([
      this.loader.loadManifest(PIN_PARTS_LOD),
      this.loader.loadCrosswalk(PIN_PARTS_LOD),
      this.library.load(),
    ]);
    if (!library) return [];
    const colors = producedColors(library.file, crosswalk);
    const inventoryLines = inventoryCounts(library.file, crosswalk);
    const titles = new Map(
      library.file.parts.id.map((id, row) => [
        `${LDRAW_PART_PREFIX}${id}`,
        library.file.parts.title[row] ?? id,
      ]),
    );
    const joining = new Set([
      ...manifest.parts.map((part) => part.id),
      ...(manifest.joiningParts ?? []),
    ]);
    const offered = [...joining].filter((part) => titles.has(part));
    const measured: Array<{ table: ConnectorTable; pin: PinPart }> = [];
    const pause = slicedPauses();
    for (const part of offered) {
      await pause();
      const [color] = colors.get(part) ?? [];
      if (color === undefined) continue;
      const loaded = await this.loader.readPartConnectors(PIN_PARTS_LOD, part);
      if (loaded.kind !== "loaded" || !collinear(loaded.connectors)) continue;
      const table = ConnectorTable.fromColumns(loaded.connectors, this.shapes, part);
      measured.push({
        table,
        pin: {
          part,
          title: titles.get(part) ?? part,
          color,
          inventoryLines: inventoryLines.get(part) ?? 0,
        },
      });
    }
    return measured.toSorted((a, b) =>
      a.pin.part < b.pin.part ? -1 : a.pin.part > b.pin.part ? 1 : 0,
    );
  }
}
