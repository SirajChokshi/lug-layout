import {
  LIBRARY_PART_CATALOG,
  PART_BUNDLE_LOADER,
  type ILibraryPartCatalog,
  type IPartBundleLoader,
  type PartConnectors,
} from "@brr/catalog";
import {
  AXIS_FREE,
  axisDimension,
  ConnectorTable,
  hasTechnicHole,
  HELD_PLACEMENT,
  LAYOUT_ASK,
  type KernelCompletion,
  type KernelJoin,
  type LatticePose,
  type LayoutCursor,
  type ModelConnectors,
  type SnapShapes,
  type TechnicSet,
} from "@brr/domain";
import { PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU } from "@brr/math";
import type { BundleLod } from "@brr/schema/bundle";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { LayoutLink } from "../layout/layout-link.ts";
import { LAYOUT_LINK, PLACEABLE_CATALOG, SNAP_SHAPES, WORLD_SESSION } from "../tokens.ts";
import { errorText } from "./error-text.ts";
import { exactLdu, orientationOfIndex, partFrameLine } from "./part-frame-reference.ts";
import { inventoryCounts, producedColors } from "./produced-colors.ts";
import type { IWorldSession, ModelFileInput } from "./world-session.ts";

const PIN_PARTS_LOD: BundleLod = "standard";
const PINS_PLUGIN = "pins";
const LDRAW_PART_PREFIX = "ldraw:";
const VECTOR_INTS = 3;
const POOL_SLICE_MS = 8;
const RANK_WORDS = 4;
const ABSENT_PROPOSALS = -1;
const GROUP_HELD = 0xffffffff;
const GROUP_MEMBERS_TOP = GROUP_HELD - 2;
const GROUP_MEMBERS = 1 << 16;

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

const ORIENTATIONS = 24;
const UPRIGHT = Array.from(
  { length: ORIENTATIONS },
  (_, index) => orientationOfIndex(index).yImage === 2,
);
const PENDING: PinRef = { kind: "pending" };
const REFUSED: PinRef = { kind: "refused" };
const NO_PAIRS: ReadonlyArray<HolePair> = [];

export interface CarriedModel {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
}

export interface IHolePins {
  carry(anchor: CarriedModel, members: ReadonlyArray<CarriedModel>): void;
  uncarry(): void;
  start(): Promise<boolean>;
  builtStudsUp(model: ModelConnectors): boolean;
  tip(model: ModelConnectors, onto: number, at: Float64Array): number | null;
  startingFor(technic: TechnicSet): boolean;
  pairs(model: ModelConnectors, pose: LatticePose): ReadonlyArray<HolePair>;
  placement(choice: PinChoice): PinPlacement;
  ref(placement: PinPlacement): PinRef;
  retryUnreached(): boolean;
  prepare(placements: ReadonlyArray<PinPlacement>, studsChecked: StudsChecked): Promise<void>;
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

function joinedHeld(joins: Joins, held: number): number | null {
  const [first, second] = joins;
  const firstHeld = heldSide(first[0], held);
  const secondHeld = heldSide(second[0], held);
  if (firstHeld === secondHeld) return null;
  return firstHeld ? second[0] : first[0];
}

type Joins = readonly [KernelJoin, KernelJoin];

interface MutablePair {
  readonly partner: number;
  readonly joins: Joins;
  readonly choices: PinChoice[];
}

function pairKey(joins: Joins): string {
  return joins.map(([placement, connector]) => `${placement}:${connector}`).join(" ");
}

function joinsOf(answer: LayoutCursor): Joins {
  const first: KernelJoin = [answer.next(), answer.next()];
  const second: KernelJoin = [answer.next(), answer.next()];
  return [first, second];
}

function completionOf(answer: LayoutCursor): KernelCompletion {
  const part = answer.next();
  const pose = answer.pose({ x: 0, z: 0, yPlates: 0, rot: 0 });
  const orientation = answer.next();
  const offset: readonly [number, number, number] = [answer.next(), answer.next(), answer.next()];
  const joins = joinsOf(answer);
  const rank: number[] = [];
  for (let k = 0; k < RANK_WORDS; k++) rank.push(answer.next());
  return {
    part,
    pose,
    orientation,
    offset,
    joins,
    rank: [rank[0] ?? 0, rank[1] ?? 0, rank[2] ?? 0, rank[3] ?? 0],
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
  private opening: Promise<boolean> | null = null;
  private loadingModule = false;
  private measuringPool = false;
  private open = false;
  private readonly pins = new Map<number, PinPart>();
  private readonly refs = new Map<string, number>();
  private readonly refused = new Set<string>();
  private readonly unreached = new Set<string>();
  private readonly preparing = new Map<string, Promise<void>>();

  constructor(
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(LIBRARY_PART_CATALOG) private readonly library: ILibraryPartCatalog,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(LAYOUT_LINK) private readonly link: LayoutLink,
  ) {}

  start(): Promise<boolean> {
    this.opening ??= this.openPins().catch((error: unknown) => {
      this.opening = null;
      throw error;
    });
    return this.opening;
  }

  startingFor(technic: TechnicSet): boolean {
    return (this.loadingModule || this.measuringPool) && hasTechnicHole(technic);
  }

  private carried: {
    readonly anchor: CarriedModel;
    readonly members: ReadonlyArray<CarriedModel>;
  } | null = null;

  carry(anchor: CarriedModel, members: ReadonlyArray<CarriedModel>): void {
    const known = this.carried;
    if (known?.anchor === anchor && known.members === members) return;
    this.carried = { anchor, members };
  }

  uncarry(): void {
    this.carried = null;
  }

  private readonly studsUp = new WeakMap<ModelConnectors, boolean>();

  builtStudsUp(model: ModelConnectors): boolean {
    const known = this.studsUp.get(model);
    if (known !== undefined) return known;
    if (!this.open) return true;
    const words = this.link.request();
    words.push(this.link.modelId(model));
    const studsUp = this.link.ask(LAYOUT_ASK.builtStudsUp).next();
    if (studsUp < 0) return true;
    this.studsUp.set(model, studsUp !== 0);
    return studsUp !== 0;
  }

  tip(model: ModelConnectors, onto: number, at: Float64Array): number | null {
    if (!this.open) return null;
    const memo = this.tipMemo;
    const revision = this.link.generation;
    if (
      memo.model === model &&
      memo.onto === onto &&
      memo.x === (at[0] ?? 0) &&
      memo.y === (at[1] ?? 0) &&
      memo.z === (at[2] ?? 0) &&
      memo.revision === revision &&
      memo.known
    ) {
      return memo.tip;
    }
    const words = this.link.request();
    words.push(this.link.modelId(model));
    words.push(onto);
    words.push(at[0] ?? 0);
    words.push(at[1] ?? 0);
    words.push(at[2] ?? 0);
    const tip = this.link.ask(LAYOUT_ASK.holeTip).next();
    const answer = tip < 0 || UPRIGHT[tip] === true ? null : tip;
    memo.model = model;
    memo.onto = onto;
    memo.x = at[0] ?? 0;
    memo.y = at[1] ?? 0;
    memo.z = at[2] ?? 0;
    memo.revision = this.link.generation;
    memo.tip = answer;
    memo.known = true;
    return answer;
  }

  private readonly tipMemo: {
    model: ModelConnectors | null;
    onto: number;
    x: number;
    y: number;
    z: number;
    revision: number;
    tip: number | null;
    known: boolean;
  } = { model: null, onto: 0, x: 0, y: 0, z: 0, revision: -1, tip: null, known: false };

  private readonly pairsFound = new Map<string, MutablePair>();

  pairs(model: ModelConnectors, pose: LatticePose): ReadonlyArray<HolePair> {
    if (!this.open) return NO_PAIRS;
    const carried = this.carried;
    const grouped = carried !== null && carried.anchor.model === model;
    const held = grouped ? GROUP_HELD : HELD_PLACEMENT;
    const words = this.link.request();
    words.push(this.link.modelId(model));
    words.pose(pose);
    if (grouped) {
      const members = carried.members;
      const count = Math.min(members.length, GROUP_MEMBERS);
      words.push(count);
      words.push(this.link.modelId(carried.anchor.model));
      words.pose(carried.anchor.pose);
      for (let k = 0; k < count; k++) {
        const member = members[k];
        if (!member) continue;
        words.push(this.link.modelId(member.model));
        words.pose(member.pose);
      }
    } else {
      words.push(-1);
    }
    const answer = this.link.ask(LAYOUT_ASK.holeProposals);
    const completions = answer.next();
    if (completions === ABSENT_PROPOSALS) return NO_PAIRS;
    const pairs = this.pairsFound;
    pairs.clear();
    const pairOf = (joins: Joins): MutablePair | null => {
      const partner = joinedHeld(joins, held);
      if (partner === null) return null;
      const found = pairs.get(pairKey(joins)) ?? { partner, joins, choices: [] };
      pairs.set(pairKey(joins), found);
      return found;
    };
    for (let c = 0; c < completions; c++) {
      const completion = completionOf(answer);
      const pin = this.pins.get(completion.part);
      const pair = pairOf(completion.joins);
      if (pin && pair) pair.choices.push({ pin, completion });
    }
    const unmet = answer.next();
    if (completions === 0 && unmet === 0) return NO_PAIRS;
    for (let u = 0; u < unmet; u++) pairOf(joinsOf(answer));
    return [...pairs.values()].map(({ partner, joins, choices }) => ({
      partner,
      joins,
      choices: choices.toSorted(
        (a, b) => compareRank(a.completion, b.completion) || mostInventoried(a, b) || byId(a, b),
      ),
    }));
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

  private async openPins(): Promise<boolean> {
    this.loadingModule = true;
    let status;
    try {
      status = await this.link.start();
    } finally {
      this.loadingModule = false;
    }
    if (status.state !== "loaded" || !status.plugins.some((plugin) => plugin.id === PINS_PLUGIN)) {
      return false;
    }
    this.measuringPool = true;
    try {
      const pool = await this.measurePool();
      const keys = await this.link.openPins(pool.map(({ table }) => table));
      keys.forEach((key, k) => {
        const pin = pool[k]?.pin;
        if (key !== null && pin) this.pins.set(key, pin);
      });
    } finally {
      this.measuringPool = false;
    }
    this.open = true;
    return true;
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
