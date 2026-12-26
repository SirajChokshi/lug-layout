import { CHUNK_LDU, chunkKey, chunkOf, isPlacementPose } from "@brr/math";
import {
  CONTRIBUTOR_ID_MAX,
  GROUP_ID_MAX,
  LABEL_MAX_LENGTH,
  LAYER_ID_MAX,
} from "@brr/schema/world";

const INITIAL_CHUNK_CAPACITY = 4;
export const SLOT_LIVE = 1;
export const SLOT_GROUPED = 2;
const SLOT_OWNED = 4;
const SLOT_NAMED = 8;

export type OffGrid = readonly [number, number];

export interface PlacementLabels {
  readonly owner?: number;
  readonly name?: string;
  readonly offGrid?: OffGrid;
}

const NO_LABELS: PlacementLabels = {};

export function isOwnerId(owner: number): boolean {
  return Number.isInteger(owner) && owner >= 0 && owner <= CONTRIBUTOR_ID_MAX;
}

function isPlacementName(name: string): boolean {
  return name.trim() === name && name !== "" && name.length <= LABEL_MAX_LENGTH;
}

export function checkLabels({ owner, name }: PlacementLabels): void {
  if (owner !== undefined && !isOwnerId(owner)) {
    throw new RangeError(`owner ${owner} is not a contributor id`);
  }
  if (name !== undefined && !isPlacementName(name)) {
    throw new RangeError(`"${name}" is not a trimmed name of 1-${LABEL_MAX_LENGTH} characters`);
  }
}

class NameTable {
  private readonly names: string[] = [];
  private readonly ids = new Map<string, number>();

  idOf(name: string): number {
    const known = this.ids.get(name);
    if (known !== undefined) return known;
    const id = this.names.length;
    this.names.push(name);
    this.ids.set(name, id);
    return id;
  }

  name(id: number): string {
    const name = this.names[id];
    if (name === undefined) throw new Error(`name ${id} isn't in the world's name table`);
    return name;
  }
}

export function isLayerId(layer: number): boolean {
  return Number.isInteger(layer) && layer >= 0 && layer <= LAYER_ID_MAX;
}

export function isGroupTag(group: number | null): boolean {
  return group === null || (Number.isInteger(group) && group >= 0 && group <= GROUP_ID_MAX);
}

export interface ChunkView {
  readonly key: number;
  readonly originX: number;
  readonly originZ: number;
  readonly revision: number;
  readonly count: number;
  readonly liveCount: number;
  readonly flags: Uint8Array;
  readonly refId: Uint32Array;
  readonly colorId: Uint16Array;
  readonly x: Int32Array;
  readonly z: Int32Array;
  readonly yPlates: Int16Array;
  readonly rot: Uint8Array;
  readonly layer: Uint16Array;
  readonly group: Uint32Array;
  readonly owner: Uint16Array;
}

export function ownerAt(chunk: Pick<ChunkView, "flags" | "owner">, slot: number): number | null {
  return ((chunk.flags[slot] ?? 0) & SLOT_OWNED) === 0 ? null : (chunk.owner[slot] ?? 0);
}

export function groupAt(chunk: Pick<ChunkView, "flags" | "group">, slot: number): number | null {
  return ((chunk.flags[slot] ?? 0) & SLOT_GROUPED) === 0 ? null : (chunk.group[slot] ?? 0);
}

export interface PlacementHandle {
  readonly chunkKey: number;
  readonly slot: number;
  readonly generation: number;
  readonly live: boolean;
  readonly refId: number;
  readonly colorId: number;
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
  readonly layer: number;
  readonly group: number | null;
  readonly owner: number | null;
  readonly name: string | null;
  readonly offGrid?: OffGrid | null;
}

function grown<T extends Uint32Array | Uint16Array | Int32Array | Int16Array | Uint8Array>(
  old: T,
  next: T,
): T {
  next.set(old);
  return next;
}

function groupFlag(group: number | null): number {
  return group === null ? 0 : SLOT_GROUPED;
}

function labelFlags({ owner, name }: PlacementLabels): number {
  return (owner === undefined ? 0 : SLOT_OWNED) | (name === undefined ? 0 : SLOT_NAMED);
}

class Chunk {
  revision = 0;
  count = 0;
  liveCount = 0;
  private capacity = INITIAL_CHUNK_CAPACITY;
  flags = new Uint8Array(INITIAL_CHUNK_CAPACITY);
  generation = new Uint32Array(INITIAL_CHUNK_CAPACITY);
  refId = new Uint32Array(INITIAL_CHUNK_CAPACITY);
  colorId = new Uint16Array(INITIAL_CHUNK_CAPACITY);
  x = new Int32Array(INITIAL_CHUNK_CAPACITY);
  z = new Int32Array(INITIAL_CHUNK_CAPACITY);
  yPlates = new Int16Array(INITIAL_CHUNK_CAPACITY);
  rot = new Uint8Array(INITIAL_CHUNK_CAPACITY);
  layer = new Uint16Array(INITIAL_CHUNK_CAPACITY);
  group = new Uint32Array(INITIAL_CHUNK_CAPACITY);
  owner = new Uint16Array(INITIAL_CHUNK_CAPACITY);
  nameId = new Uint32Array(INITIAL_CHUNK_CAPACITY);
  private readonly offGrids = new Map<number, OffGrid>();
  private freeSlots = new Uint32Array(INITIAL_CHUNK_CAPACITY);
  private freeCount = 0;

  readonly originX: number;
  readonly originZ: number;

  constructor(
    readonly key: number,
    chunkX: number,
    chunkZ: number,
    private readonly names: NameTable,
  ) {
    this.originX = chunkX * CHUNK_LDU;
    this.originZ = chunkZ * CHUNK_LDU;
    this.live = {
      key,
      originX: this.originX,
      originZ: this.originZ,
      revision: 0,
      count: 0,
      liveCount: 0,
      flags: this.flags,
      refId: this.refId,
      colorId: this.colorId,
      x: this.x,
      z: this.z,
      yPlates: this.yPlates,
      rot: this.rot,
      layer: this.layer,
      group: this.group,
      owner: this.owner,
    };
  }

  private grow(): void {
    this.capacity *= 2;
    this.flags = grown(this.flags, new Uint8Array(this.capacity));
    this.generation = grown(this.generation, new Uint32Array(this.capacity));
    this.refId = grown(this.refId, new Uint32Array(this.capacity));
    this.colorId = grown(this.colorId, new Uint16Array(this.capacity));
    this.x = grown(this.x, new Int32Array(this.capacity));
    this.z = grown(this.z, new Int32Array(this.capacity));
    this.yPlates = grown(this.yPlates, new Int16Array(this.capacity));
    this.rot = grown(this.rot, new Uint8Array(this.capacity));
    this.layer = grown(this.layer, new Uint16Array(this.capacity));
    this.group = grown(this.group, new Uint32Array(this.capacity));
    this.owner = grown(this.owner, new Uint16Array(this.capacity));
    this.nameId = grown(this.nameId, new Uint32Array(this.capacity));
    this.freeSlots = grown(this.freeSlots, new Uint32Array(this.capacity));
  }

  private takeSlot(): number {
    if (this.freeCount > 0) {
      this.freeCount--;
      return this.freeSlots[this.freeCount] ?? 0;
    }
    if (this.count === this.capacity) this.grow();
    return this.count++;
  }

  push(
    refId: number,
    colorId: number,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    layer: number,
    group: number | null,
    labels: PlacementLabels,
  ): number {
    const slot = this.takeSlot();
    this.flags[slot] = SLOT_LIVE | groupFlag(group) | labelFlags(labels);
    this.refId[slot] = refId;
    this.colorId[slot] = colorId;
    this.x[slot] = x;
    this.z[slot] = z;
    this.yPlates[slot] = yPlates;
    this.rot[slot] = rot;
    this.layer[slot] = layer;
    this.group[slot] = group ?? 0;
    this.owner[slot] = labels.owner ?? 0;
    this.nameId[slot] = labels.name === undefined ? 0 : this.names.idOf(labels.name);
    if (labels.offGrid === undefined) this.offGrids.delete(slot);
    else this.offGrids.set(slot, labels.offGrid);
    this.liveCount++;
    this.revision++;
    return slot;
  }

  regroup(slot: number, group: number | null): void {
    const labels = (this.flags[slot] ?? 0) & (SLOT_OWNED | SLOT_NAMED);
    this.flags[slot] = SLOT_LIVE | groupFlag(group) | labels;
    this.group[slot] = group ?? 0;
    this.revision++;
  }

  nameAt(slot: number): string | null {
    return ((this.flags[slot] ?? 0) & SLOT_NAMED) === 0
      ? null
      : this.names.name(this.nameId[slot] ?? 0);
  }

  offGridAt(slot: number): OffGrid | null {
    return this.offGrids.get(slot) ?? null;
  }

  isLive(slot: number, generation: number): boolean {
    return (
      slot < this.count &&
      ((this.flags[slot] ?? 0) & SLOT_LIVE) !== 0 &&
      this.generation[slot] === generation
    );
  }

  release(slot: number): void {
    this.offGrids.delete(slot);
    this.flags[slot] = 0;
    this.generation[slot] = ((this.generation[slot] ?? 0) + 1) >>> 0;
    this.freeSlots[this.freeCount++] = slot;
    this.liveCount--;
    this.revision++;
  }

  private readonly live: { -readonly [K in keyof ChunkView]: ChunkView[K] };

  liveView(): ChunkView {
    const live = this.live;
    live.revision = this.revision;
    live.count = this.count;
    live.liveCount = this.liveCount;
    live.flags = this.flags;
    live.refId = this.refId;
    live.colorId = this.colorId;
    live.x = this.x;
    live.z = this.z;
    live.yPlates = this.yPlates;
    live.rot = this.rot;
    live.layer = this.layer;
    live.group = this.group;
    live.owner = this.owner;
    return live;
  }

  view(): ChunkView {
    const n = this.count;
    return {
      key: this.key,
      originX: this.originX,
      originZ: this.originZ,
      revision: this.revision,
      count: n,
      liveCount: this.liveCount,
      flags: this.flags.subarray(0, n),
      refId: this.refId.subarray(0, n),
      colorId: this.colorId.subarray(0, n),
      x: this.x.subarray(0, n),
      z: this.z.subarray(0, n),
      yPlates: this.yPlates.subarray(0, n),
      rot: this.rot.subarray(0, n),
      layer: this.layer.subarray(0, n),
      group: this.group.subarray(0, n),
      owner: this.owner.subarray(0, n),
    };
  }
}

class SlotHandle implements PlacementHandle {
  constructor(
    private readonly chunk: Chunk,
    readonly slot: number,
    readonly generation: number,
  ) {}

  get chunkKey(): number {
    return this.chunk.key;
  }

  get live(): boolean {
    return this.chunk.isLive(this.slot, this.generation);
  }

  private liveSlot(): number {
    if (!this.live) {
      throw new Error(`placement handle (chunk ${this.chunk.key}, slot ${this.slot}) is stale`);
    }
    return this.slot;
  }

  get refId(): number {
    return this.chunk.refId[this.liveSlot()] ?? 0;
  }

  get colorId(): number {
    return this.chunk.colorId[this.liveSlot()] ?? 0;
  }

  get x(): number {
    return this.chunk.x[this.liveSlot()] ?? 0;
  }

  get z(): number {
    return this.chunk.z[this.liveSlot()] ?? 0;
  }

  get yPlates(): number {
    return this.chunk.yPlates[this.liveSlot()] ?? 0;
  }

  get rot(): number {
    return this.chunk.rot[this.liveSlot()] ?? 0;
  }

  get layer(): number {
    return this.chunk.layer[this.liveSlot()] ?? 0;
  }

  get group(): number | null {
    return groupAt(this.chunk, this.liveSlot());
  }

  get owner(): number | null {
    return ownerAt(this.chunk, this.liveSlot());
  }

  get name(): string | null {
    return this.chunk.nameAt(this.liveSlot());
  }

  get offGrid(): OffGrid | null {
    return this.chunk.offGridAt(this.liveSlot());
  }

  belongsTo(chunk: Chunk): boolean {
    return chunk === this.chunk;
  }
}

function checkGroupTag(group: number | null): void {
  if (!isGroupTag(group)) throw new RangeError(`group ${String(group)} is not a group id`);
}

export class World {
  private readonly names = new NameTable();
  private readonly byKey = new Map<number, Chunk>();
  private readonly ordered: Chunk[] = [];
  private live = 0;
  private writes = 0;

  get size(): number {
    return this.live;
  }

  get revision(): number {
    return this.writes;
  }

  add(
    refId: number,
    colorId: number,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    layer: number,
    group: number | null,
    labels: PlacementLabels = NO_LABELS,
  ): PlacementHandle {
    if (!isPlacementPose(x, z, yPlates, rot)) {
      throw new RangeError(
        `placement (${x}, ${yPlates}, ${z}) turned ${rot} is not a placement pose: x and z whole LDU within int32, yPlates within int16, a quarter turn 0-3`,
      );
    }
    if (!isLayerId(layer)) throw new RangeError(`layer ${layer} is not a layer id`);
    checkGroupTag(group);
    checkLabels(labels);
    const chunkX = chunkOf(x);
    const chunkZ = chunkOf(z);
    const key = chunkKey(chunkX, chunkZ);
    let chunk = this.byKey.get(key);
    if (!chunk) {
      chunk = new Chunk(key, chunkX, chunkZ, this.names);
      this.byKey.set(key, chunk);
      this.ordered.push(chunk);
    }
    const slot = chunk.push(refId, colorId, x, z, yPlates, rot, layer, group, labels);
    this.live++;
    this.writes++;
    return new SlotHandle(chunk, slot, chunk.generation[slot] ?? 0);
  }

  regroup(handle: PlacementHandle, group: number | null): void {
    checkGroupTag(group);
    this.ownChunk(handle).regroup(handle.slot, group);
    this.writes++;
  }

  remove(handle: PlacementHandle): void {
    this.ownChunk(handle).release(handle.slot);
    this.live--;
    this.writes++;
  }

  chunks(): ReadonlyArray<ChunkView> {
    return this.ordered.map((chunk) => chunk.view());
  }

  chunkCount(): number {
    return this.ordered.length;
  }

  liveChunk(index: number): ChunkView | undefined {
    return this.ordered[index]?.liveView();
  }

  nameIn(view: Pick<ChunkView, "key">): (slot: number) => string | null {
    const chunk = this.byKey.get(view.key);
    if (!chunk) throw new Error(`chunk ${view.key} isn't in this world`);
    return (slot) => chunk.nameAt(slot);
  }

  handlesAt(x: number, z: number): PlacementHandle[] {
    const chunk = this.byKey.get(chunkKey(chunkOf(x), chunkOf(z)));
    const handles: PlacementHandle[] = [];
    if (!chunk) return handles;
    for (let slot = 0; slot < chunk.count; slot++) {
      if (
        ((chunk.flags[slot] ?? 0) & SLOT_LIVE) !== 0 &&
        chunk.x[slot] === x &&
        chunk.z[slot] === z
      ) {
        handles.push(new SlotHandle(chunk, slot, chunk.generation[slot] ?? 0));
      }
    }
    return handles;
  }

  offGridIn(view: Pick<ChunkView, "key">): (slot: number) => OffGrid | null {
    const chunk = this.byKey.get(view.key);
    if (!chunk) throw new Error(`chunk ${view.key} isn't in this world`);
    return (slot) => chunk.offGridAt(slot);
  }

  has(refId: number, colorId: number, x: number, z: number, yPlates: number, rot: number): boolean {
    if (!isPlacementPose(x, z, yPlates, rot)) return false;
    const chunk = this.byKey.get(chunkKey(chunkOf(x), chunkOf(z)));
    if (!chunk) return false;
    for (let slot = 0; slot < chunk.count; slot++) {
      if (
        ((chunk.flags[slot] ?? 0) & SLOT_LIVE) !== 0 &&
        chunk.refId[slot] === refId &&
        chunk.colorId[slot] === colorId &&
        chunk.x[slot] === x &&
        chunk.z[slot] === z &&
        chunk.yPlates[slot] === yPlates &&
        chunk.rot[slot] === rot
      ) {
        return true;
      }
    }
    return false;
  }

  private ownChunk(handle: PlacementHandle): Chunk {
    const chunk = this.byKey.get(handle.chunkKey);
    if (!chunk || !(handle instanceof SlotHandle) || !handle.belongsTo(chunk) || !handle.live) {
      throw new Error(
        `placement handle (chunk ${handle.chunkKey}, slot ${handle.slot}) is stale or from another world`,
      );
    }
    return chunk;
  }
}
