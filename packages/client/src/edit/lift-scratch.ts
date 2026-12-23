import { PLATE_LDU } from "@brr/math";
import type { WorldBox } from "@brr/render";
import {
  posedPartBoxes,
  posedStudAt,
  type StudSet,
  writeFlatTopsAt,
  writePosedWorldBox,
  type MutableWorldBox,
  type PlacedModel,
} from "./placed-chunks.ts";
import type { Placeable } from "./placeable.ts";
import type { SupportModel } from "./track-obstacles.ts";

class LiftedOwners implements ReadonlySet<number> {
  constructor(private readonly lifted: LiftedModels) {}

  get size(): number {
    return this.lifted.size;
  }

  has(owner: number): boolean {
    return this.lifted.hasOwner(owner);
  }

  forEach(visit: (owner: number, again: number, set: ReadonlySet<number>) => void): void {
    for (let i = 0; i < this.lifted.size; i++) {
      const owner = this.lifted.ownerAt(i);
      visit(owner, owner, this);
    }
  }

  entries(): SetIterator<[number, number]> {
    return this.owners().entries();
  }

  keys(): SetIterator<number> {
    return this.owners().keys();
  }

  values(): SetIterator<number> {
    return this.owners().values();
  }

  [Symbol.iterator](): SetIterator<number> {
    return this.values();
  }

  private owners(): Set<number> {
    const owners = new Set<number>();
    for (let i = 0; i < this.lifted.size; i++) owners.add(this.lifted.ownerAt(i));
    return owners;
  }
}

export class LiftedModels implements ReadonlySet<PlacedModel> {
  readonly owners: ReadonlySet<number> = new LiftedOwners(this);
  private readonly ownerList: number[] = [];
  private readonly modelList: PlacedModel[] = [];
  private readonly ownerIndex = new Map<number, number>();
  private readonly modelIndex = new Set<PlacedModel>();
  private count = 0;

  get size(): number {
    return this.count;
  }

  clear(): void {
    this.truncate(0);
  }

  truncate(count: number): void {
    const next = Math.min(this.count, count);
    for (let i = next; i < this.count; i++) {
      const model = this.modelList[i];
      this.ownerIndex.delete(this.ownerList[i] ?? -1);
      if (model) this.modelIndex.delete(model);
    }
    this.count = next;
  }

  set(owner: number, model: PlacedModel): void {
    const at = this.ownerIndex.get(owner);
    if (at !== undefined) {
      const was = this.modelList[at];
      if (was) this.modelIndex.delete(was);
      this.modelList[at] = model;
      this.modelIndex.add(model);
      return;
    }
    this.add(owner, model);
  }

  add(owner: number, model: PlacedModel): void {
    this.ownerList[this.count] = owner;
    this.modelList[this.count] = model;
    this.ownerIndex.set(owner, this.count);
    this.modelIndex.add(model);
    this.count++;
  }

  ownerAt(index: number): number {
    return this.ownerList[index] ?? -1;
  }

  modelAt(index: number): PlacedModel | undefined {
    return index < this.count ? this.modelList[index] : undefined;
  }

  hasOwner(owner: number): boolean {
    return this.ownerIndex.has(owner);
  }

  has(model: PlacedModel): boolean {
    return this.modelIndex.has(model);
  }

  copyFrom(other: LiftedModels): void {
    this.clear();
    for (let i = 0; i < other.size; i++) {
      const model = other.modelAt(i);
      if (model) this.add(other.ownerAt(i), model);
    }
  }

  forEach(
    visit: (model: PlacedModel, again: PlacedModel, set: ReadonlySet<PlacedModel>) => void,
  ): void {
    for (let i = 0; i < this.count; i++) {
      const model = this.modelList[i];
      if (model) visit(model, model, this);
    }
  }

  entries(): SetIterator<[PlacedModel, PlacedModel]> {
    return this.models().entries();
  }

  keys(): SetIterator<PlacedModel> {
    return this.models().keys();
  }

  values(): SetIterator<PlacedModel> {
    return this.models().values();
  }

  [Symbol.iterator](): SetIterator<PlacedModel> {
    return this.values();
  }

  private models(): Set<PlacedModel> {
    return new Set(this.modelList.slice(0, this.count));
  }
}

export class HeldSupport implements SupportModel {
  placeable: Placeable;
  private x = 0;
  private z = 0;
  private yLdu = 0;
  private rot = 0;
  private readonly posed: MutableWorldBox = {
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
  };
  private readonly posedPose = { x: 0, z: 0, yPlates: 0, rot: 0 };

  constructor(placeable: Placeable) {
    this.placeable = placeable;
  }

  get box(): WorldBox {
    return this.posed;
  }

  get pose(): {
    readonly x: number;
    readonly z: number;
    readonly yPlates: number;
    readonly rot: number;
  } {
    return this.posedPose;
  }

  at(placeable: Placeable, x: number, z: number, yLdu: number, rot: number): this {
    this.placeable = placeable;
    this.x = x;
    this.z = z;
    this.yLdu = yLdu;
    this.rot = rot;
    this.posedPose.x = x;
    this.posedPose.z = z;
    this.posedPose.yPlates = yLdu / PLATE_LDU;
    this.posedPose.rot = rot;
    writePosedWorldBox(placeable.box, x, z, yLdu, rot, this.posed);
    return this;
  }

  seatsStudAt(cellX: number, cellZ: number, baseLdu: number): boolean {
    return this.studAt(cellX, cellZ, baseLdu, "seats");
  }

  studAt(cellX: number, cellZ: number, baseLdu: number, studs: StudSet): boolean {
    return posedStudAt(
      this.placeable,
      this.x,
      this.z,
      this.rot,
      this.yLdu,
      cellX,
      cellZ,
      baseLdu,
      studs,
    );
  }

  flatTopsAt(baseLdu: number, out: number[]): void {
    writeFlatTopsAt(this.placeable, this.x, this.z, this.rot, this.yLdu, baseLdu, out);
  }

  worldPartBoxes(): Float64Array {
    return posedPartBoxes(this.placeable.partBoxes, this.x, this.z, this.yLdu, this.rot);
  }
}
