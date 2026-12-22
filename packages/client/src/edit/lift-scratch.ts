import type { WorldBox } from "@brr/render";
import {
  posedPartBoxes,
  posedSeatsStudAt,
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
  private count = 0;

  get size(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  set(owner: number, model: PlacedModel): void {
    for (let i = 0; i < this.count; i++) {
      if (this.ownerList[i] !== owner) continue;
      this.modelList[i] = model;
      return;
    }
    this.add(owner, model);
  }

  add(owner: number, model: PlacedModel): void {
    this.ownerList[this.count] = owner;
    this.modelList[this.count] = model;
    this.count++;
  }

  ownerAt(index: number): number {
    return this.ownerList[index] ?? -1;
  }

  modelAt(index: number): PlacedModel | undefined {
    return index < this.count ? this.modelList[index] : undefined;
  }

  hasOwner(owner: number): boolean {
    for (let i = 0; i < this.count; i++) if (this.ownerList[i] === owner) return true;
    return false;
  }

  has(model: PlacedModel): boolean {
    for (let i = 0; i < this.count; i++) if (this.modelList[i] === model) return true;
    return false;
  }

  copyFrom(other: LiftedModels): void {
    this.count = 0;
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

  constructor(placeable: Placeable) {
    this.placeable = placeable;
  }

  get box(): WorldBox {
    return this.posed;
  }

  at(placeable: Placeable, x: number, z: number, yLdu: number, rot: number): this {
    this.placeable = placeable;
    this.x = x;
    this.z = z;
    this.yLdu = yLdu;
    this.rot = rot;
    writePosedWorldBox(placeable.box, x, z, yLdu, rot, this.posed);
    return this;
  }

  seatsStudAt(cellX: number, cellZ: number, baseLdu: number): boolean {
    return posedSeatsStudAt(
      this.placeable,
      this.x,
      this.z,
      this.rot,
      this.yLdu,
      cellX,
      cellZ,
      baseLdu,
    );
  }

  studTopAt(cellX: number, cellZ: number, baseLdu: number): boolean {
    return posedSeatsStudAt(
      this.placeable,
      this.x,
      this.z,
      this.rot,
      this.yLdu,
      cellX,
      cellZ,
      baseLdu,
      "tops",
    );
  }

  flatTopsAt(baseLdu: number, out: number[]): void {
    writeFlatTopsAt(this.placeable, this.x, this.z, this.rot, this.yLdu, baseLdu, out);
  }

  worldPartBoxes(): Float64Array {
    return posedPartBoxes(this.placeable.partBoxes, this.x, this.z, this.yLdu, this.rot);
  }
}
