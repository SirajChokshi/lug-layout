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
  connectorWords,
  type FaceColumns,
  type KernelCompletion,
  type KernelJoin,
  type KernelRegion,
  type LatticePose,
  type LayoutKernel,
  type SnapShapes,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, rot90Cos, rot90Sin, type Rot90 } from "@brr/math";
import type { BundleLod } from "@brr/schema/bundle";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { ILayoutKernelLoader } from "../layout/layout-kernel-loader.ts";
import { LAYOUT_KERNEL_LOADER, PLACEABLE_CATALOG, SNAP_SHAPES, WORLD_SESSION } from "../tokens.ts";
import { exactLdu, orientationOfIndex, partFrameLine } from "./part-frame-reference.ts";
import { producedColors } from "./produced-colors.ts";
import type { IWorldSession, ModelFileInput } from "./world-session.ts";

const PIN_PARTS_LOD: BundleLod = "standard";
const PINS_PLUGIN = "pins";
const LDRAW_PART_PREFIX = "ldraw:";
const VECTOR_INTS = 3;
const HELD_PLACEMENT = 2 ** 32 - 1;
const NEAR_MARGIN_SIXTEENTHS = 16;
const PLATE_SIXTEENTHS = PLATE_LDU * SIXTEENTHS_PER_LDU;

export interface PinPart {
  readonly part: string;
  readonly title: string;
  readonly color: number;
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

export interface IHoleWorld {
  insert(placement: number, model: FaceColumns, pose: LatticePose): void;
  remove(placement: number): void;
  clear(): void;
}

export interface IHolePins extends IHoleWorld {
  start(): Promise<boolean>;
  pairs(model: FaceColumns, pose: LatticePose): ReadonlyArray<HolePair>;
  placement(choice: PinChoice): PinPlacement;
  ref(placement: PinPlacement): PinRef;
  prepare(placements: ReadonlyArray<PinPlacement>, studsChecked: StudsChecked): Promise<void>;
}

interface Placed {
  readonly model: FaceColumns;
  readonly pose: LatticePose;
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

function byId(a: PinChoice, b: PinChoice): number {
  return a.pin.part < b.pin.part ? -1 : a.pin.part > b.pin.part ? 1 : 0;
}

function joinedHeld(joins: readonly [KernelJoin, KernelJoin]): number | null {
  const [first, second] = joins;
  if (first[0] === HELD_PLACEMENT) return second[0];
  if (second[0] === HELD_PLACEMENT) return first[0];
  return null;
}

function pairKey(joins: readonly [KernelJoin, KernelJoin]): string {
  return joins.map(([placement, connector]) => `${placement}:${connector}`).join(" ");
}

function regionAround(model: FaceColumns, pose: LatticePose): KernelRegion | null {
  const rot = pose.rot as Rot90;
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < model.count; i++) {
    if ((model.axis[i] ?? AXIS_FREE) === AXIS_FREE) continue;
    const o = i * VECTOR_INTS;
    const x = model.origin[o] ?? 0;
    const z = model.origin[o + 2] ?? 0;
    const at = [
      cos * x + sin * z + pose.x * SIXTEENTHS_PER_LDU,
      (model.origin[o + 1] ?? 0) + pose.yPlates * PLATE_SIXTEENTHS,
      -sin * x + cos * z + pose.z * SIXTEENTHS_PER_LDU,
    ];
    for (let k = 0; k < VECTOR_INTS; k++) {
      min[k] = Math.min(min[k] ?? 0, (at[k] ?? 0) - NEAR_MARGIN_SIXTEENTHS);
      max[k] = Math.max(max[k] ?? 0, (at[k] ?? 0) + NEAR_MARGIN_SIXTEENTHS);
    }
  }
  if (!Number.isFinite(min[0])) return null;
  return {
    min: [min[0] ?? 0, min[1] ?? 0, min[2] ?? 0],
    max: [max[0] ?? 0, max[1] ?? 0, max[2] ?? 0],
  };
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

@injectable()
export class HolePins implements IHolePins {
  private kernel: LayoutKernel | null = null;
  private opening: Promise<boolean> | null = null;
  private readonly keys = new WeakMap<FaceColumns, number>();
  private nextKey = 1;
  private readonly pins = new Map<number, PinPart>();
  private readonly placed = new Map<number, Placed>();
  private readonly refs = new Map<string, number>();
  private readonly refused = new Set<string>();
  private readonly preparing = new Map<string, Promise<void>>();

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

  insert(placement: number, model: FaceColumns, pose: LatticePose): void {
    this.remove(placement);
    this.placed.set(placement, { model, pose });
    this.mirror(placement, model, pose);
  }

  remove(placement: number): void {
    if (this.placed.delete(placement)) this.kernel?.unplace(placement);
  }

  clear(): void {
    for (const placement of this.placed.keys()) this.kernel?.unplace(placement);
    this.placed.clear();
  }

  pairs(model: FaceColumns, pose: LatticePose): ReadonlyArray<HolePair> {
    const kernel = this.kernel;
    if (!kernel) return NO_PAIRS;
    const key = this.keyOf(kernel, model);
    const near = regionAround(model, pose);
    if (key === null || near === null) return NO_PAIRS;
    if (kernel.place(HELD_PLACEMENT, key, pose) !== "placed") return NO_PAIRS;
    try {
      const proposals = kernel.propose(near);
      const pairs = new Map<
        string,
        { partner: number; joins: readonly [KernelJoin, KernelJoin]; choices: PinChoice[] }
      >();
      const pairOf = (joins: readonly [KernelJoin, KernelJoin]) => {
        const partner = joinedHeld(joins);
        if (partner === null) return null;
        const key = pairKey(joins);
        const found = pairs.get(key) ?? { partner, joins, choices: [] };
        pairs.set(key, found);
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
        choices: choices.toSorted((a, b) => compareRank(a.completion, b.completion) || byId(a, b)),
      }));
    } finally {
      kernel.unplace(HELD_PLACEMENT);
    }
  }

  placement(choice: PinChoice): PinPlacement {
    return pinPlacement(choice);
  }

  ref(placement: PinPlacement): PinRef {
    const refId = this.refs.get(placement.key);
    if (refId !== undefined) return { kind: "ready", refId };
    return this.refused.has(placement.key) ? REFUSED : PENDING;
  }

  async prepare(
    placements: ReadonlyArray<PinPlacement>,
    studsChecked: StudsChecked,
  ): Promise<void> {
    await Promise.all(placements.map((placement) => this.prepared(placement, studsChecked)));
  }

  private async open(): Promise<boolean> {
    const kernel = await this.kernels.load();
    if (!kernel || !kernel.plugins.some((plugin) => plugin.id === PINS_PLUGIN)) return false;
    const pool = await this.measurePool();
    this.kernel = kernel;
    for (const { table, pin } of pool) {
      const key = this.keyOf(kernel, table);
      if (key !== null) this.pins.set(key, pin);
    }
    for (const [placement, { model, pose }] of this.placed) this.mirror(placement, model, pose);
    return true;
  }

  private mirror(placement: number, model: FaceColumns, pose: LatticePose): void {
    const kernel = this.kernel;
    if (!kernel) return;
    const key = this.keyOf(kernel, model);
    if (key !== null) kernel.place(placement, key, pose);
  }

  private keyOf(kernel: LayoutKernel, model: FaceColumns): number | null {
    const known = this.keys.get(model);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    const words = connectorWords(model, this.shapes);
    if (kernel.partLoad(key, words).kind !== "loaded") return null;
    for (const plugin of kernel.plugins) {
      if (kernel.pluginLoad(plugin.id, key, words, plugin.format).kind !== "loaded") return null;
    }
    this.keys.set(model, key);
    return key;
  }

  private prepared(placement: PinPlacement, studsChecked: StudsChecked): Promise<void> {
    if (this.refs.has(placement.key) || this.refused.has(placement.key)) return Promise.resolve();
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
    const added = await this.session.addModelFile(placement.file, "quiet");
    if (added.kind === "refused") {
      this.refused.add(placement.key);
      return;
    }
    await studsChecked(added.item);
    const refId = this.catalog.itemRefId(added.item);
    if (refId === null) this.refused.add(placement.key);
    else this.refs.set(placement.key, refId);
  }

  private async measurePool(): Promise<ReadonlyArray<{ table: ConnectorTable; pin: PinPart }>> {
    const [manifest, crosswalk, library] = await Promise.all([
      this.loader.loadManifest(PIN_PARTS_LOD),
      this.loader.loadCrosswalk(PIN_PARTS_LOD),
      this.library.load(),
    ]);
    const colors = library
      ? producedColors(library.file, crosswalk)
      : new Map<string, ReadonlyArray<number>>();
    const listed = new Set(library?.file.parts.id ?? []);
    const offered = manifest.parts.filter(
      (part) =>
        listed.has(part.id.replace(LDRAW_PART_PREFIX, "")) &&
        (colors.get(part.id) ?? []).length > 0,
    );
    const measured = await Promise.all(
      offered.map(async (part) => {
        const loaded = await this.loader.readPartConnectors(PIN_PARTS_LOD, part.id);
        const [color] = colors.get(part.id) ?? [];
        if (loaded.kind !== "loaded" || !collinear(loaded.connectors) || color === undefined) {
          return null;
        }
        const table = ConnectorTable.fromColumns(loaded.connectors, this.shapes, part.id);
        return { table, pin: { part: part.id, title: part.title, color } };
      }),
    );
    return measured
      .filter((entry) => entry !== null)
      .toSorted((a, b) => (a.pin.part < b.pin.part ? -1 : a.pin.part > b.pin.part ? 1 : 0));
  }
}
