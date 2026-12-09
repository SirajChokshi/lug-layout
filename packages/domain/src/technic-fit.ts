import type { PartTechnic } from "@brr/schema/bundle";
import { IDENTIFICATION_RESIDUAL_LDU, type PartInstances } from "./connect/submodel-frames.ts";

const TECHNIC_HOLE = 1;
const TECHNIC_SHAFT = 2;
const TECHNIC_BOX_FLOATS = 6;
export const NO_TECHNIC_ITEM = -1;
const AXES = 3;
const MATRIX_FLOATS = 12;
const MATRIX_ROW = 4;

export interface TechnicSet {
  readonly count: number;
  readonly itemOfInstance: ArrayLike<number>;
  readonly kind: ArrayLike<number>;
  readonly box: ArrayLike<number>;
  readonly featureStart: ArrayLike<number>;
  readonly axis: ArrayLike<number>;
  readonly atU: ArrayLike<number>;
  readonly atV: ArrayLike<number>;
  readonly from: ArrayLike<number>;
  readonly bins: ArrayLike<number>;
  readonly radiusStart: ArrayLike<number>;
  readonly radii: ArrayLike<number>;
}

export interface PosedTechnic extends TechnicSet {
  readonly box: Float64Array;
  readonly axis: Uint8Array;
  readonly atU: Int32Array;
  readonly atV: Int32Array;
  readonly from: Int32Array;
  readonly radii: Int32Array;
}

export interface TechnicColumns extends PosedTechnic {
  readonly itemOfInstance: Int32Array;
  readonly kind: Uint8Array;
  readonly featureStart: Int32Array;
  readonly bins: Int32Array;
  readonly radiusStart: Int32Array;
}

function firstOtherAxis(axis: number): number {
  return axis === 0 ? 1 : 0;
}

function secondOtherAxis(axis: number): number {
  return axis === 2 ? 1 : 2;
}

function identified(value: number): number {
  const whole = Math.round(value);
  return Math.abs(value - whole) <= IDENTIFICATION_RESIDUAL_LDU ? whole : value;
}

class SignedPermutation {
  private readonly linear = new Int8Array(AXES * AXES);
  private readonly offset = new Int32Array(AXES);

  identify(matrices: ArrayLike<number>, instance: number): boolean {
    const o = instance * MATRIX_FLOATS;
    for (let row = 0; row < AXES; row++) {
      let entries = 0;
      for (let col = 0; col < AXES; col++) {
        const value = identified(matrices[o + row * MATRIX_ROW + col] ?? 0);
        if (value !== 0 && value !== 1 && value !== -1) return false;
        if (value !== 0) entries++;
        this.linear[row * AXES + col] = value;
      }
      const shift = identified(matrices[o + row * MATRIX_ROW + AXES] ?? 0);
      if (entries !== 1 || !Number.isInteger(shift)) return false;
      this.offset[row] = shift;
    }
    for (let axis = 0; axis < AXES; axis++) {
      if (this.imageOf(axis) < 0) return false;
    }
    return true;
  }

  turnFeature(from: TechnicSet, f: number, out: PosedTechnic): void {
    const axis = from.axis[f] ?? 0;
    const atU = from.atU[f] ?? 0;
    const atV = from.atV[f] ?? 0;
    const start = from.from[f] ?? 0;
    const bins = from.bins[f] ?? 0;
    const x = axis === 0 ? 0 : atU;
    const y = axis === 0 ? atU : axis === 1 ? 0 : atV;
    const z = axis === 2 ? 0 : atV;
    const image = this.imageOf(axis);
    const sign = this.linear[image * AXES + axis] ?? 0;
    const shift = this.offset[image] ?? 0;
    out.axis[f] = image;
    out.atU[f] = this.apply(firstOtherAxis(image), x, y, z);
    out.atV[f] = this.apply(secondOtherAxis(image), x, y, z);
    out.from[f] = sign > 0 ? start + shift : shift - start - bins;
    const r = from.radiusStart[f] ?? 0;
    if (sign > 0) {
      for (let k = 0; k < bins; k++) out.radii[r + k] = from.radii[r + k] ?? 0;
      return;
    }
    for (let lo = r, hi = r + bins - 1; lo <= hi; lo++, hi--) {
      const low = from.radii[lo] ?? 0;
      out.radii[lo] = from.radii[hi] ?? 0;
      out.radii[hi] = low;
    }
  }

  private imageOf(axis: number): number {
    for (let row = 0; row < AXES; row++) {
      if ((this.linear[row * AXES + axis] ?? 0) !== 0) return row;
    }
    return -1;
  }

  private sourceOf(row: number): number {
    for (let axis = 0; axis < AXES; axis++) {
      if ((this.linear[row * AXES + axis] ?? 0) !== 0) return axis;
    }
    return -1;
  }

  private apply(row: number, x: number, y: number, z: number): number {
    const r = row * AXES;
    return (
      (this.linear[r] ?? 0) * x +
      (this.linear[r + 1] ?? 0) * y +
      (this.linear[r + 2] ?? 0) * z +
      (this.offset[row] ?? 0)
    );
  }
}

function profiles(technic: PartTechnic): number {
  return technic.holes.length > 0 ? technic.holes.length : (technic.shaft?.components.length ?? 0);
}

function profileBins(technic: PartTechnic): number {
  let bins = 0;
  for (const hole of technic.holes) bins += hole.radii.length;
  if (technic.holes.length > 0) return bins;
  for (const component of technic.shaft?.components ?? []) bins += component.radii.length;
  return bins;
}

function writeFeature(
  set: TechnicColumns,
  f: number,
  r: number,
  axis: number,
  at: readonly [number, number],
  from: number,
  radii: ReadonlyArray<number>,
): void {
  set.axis[f] = axis;
  set.atU[f] = at[0];
  set.atV[f] = at[1];
  set.from[f] = from;
  set.bins[f] = radii.length;
  set.radiusStart[f] = r;
  set.radii.set(radii, r);
}

export function modelTechnic(
  parts: ReadonlyArray<PartTechnic | null>,
  instances: PartInstances,
  boxes: ArrayLike<number>,
): TechnicColumns {
  const turn = new SignedPermutation();
  const itemOfInstance = new Int32Array(instances.count).fill(NO_TECHNIC_ITEM);
  let items = 0;
  let features = 0;
  let bins = 0;
  for (let i = 0; i < instances.count; i++) {
    const technic = parts[instances.partIndex[i] ?? -1] ?? null;
    if (!technic || profiles(technic) === 0 || !turn.identify(instances.matrices, i)) continue;
    itemOfInstance[i] = items++;
    features += profiles(technic);
    bins += profileBins(technic);
  }
  const set: TechnicColumns = {
    count: items,
    itemOfInstance,
    kind: new Uint8Array(items),
    box: new Float64Array(items * TECHNIC_BOX_FLOATS),
    featureStart: new Int32Array(items + 1),
    axis: new Uint8Array(features),
    atU: new Int32Array(features),
    atV: new Int32Array(features),
    from: new Int32Array(features),
    bins: new Int32Array(features),
    radiusStart: new Int32Array(features),
    radii: new Int32Array(bins),
  };
  let f = 0;
  let r = 0;
  for (let i = 0; i < instances.count; i++) {
    const item = itemOfInstance[i] ?? NO_TECHNIC_ITEM;
    const technic = parts[instances.partIndex[i] ?? -1] ?? null;
    if (item === NO_TECHNIC_ITEM || !technic || !turn.identify(instances.matrices, i)) continue;
    set.kind[item] = technic.holes.length > 0 ? TECHNIC_HOLE : TECHNIC_SHAFT;
    for (let k = 0; k < TECHNIC_BOX_FLOATS; k++) {
      set.box[item * TECHNIC_BOX_FLOATS + k] = boxes[i * TECHNIC_BOX_FLOATS + k] ?? 0;
    }
    set.featureStart[item] = f;
    const first = f;
    if (technic.holes.length > 0) {
      for (const hole of technic.holes) {
        writeFeature(set, f++, r, hole.axis, hole.at, hole.from, hole.radii);
        r += hole.radii.length;
      }
    } else if (technic.shaft) {
      const { axis, at, components } = technic.shaft;
      for (const component of components) {
        writeFeature(set, f++, r, axis, at, component.from, component.radii);
        r += component.radii.length;
      }
    }
    for (let k = first; k < f; k++) turn.turnFeature(set, k, set);
  }
  set.featureStart[items] = f;
  return set;
}

export function hasTechnicHole(technic: TechnicSet): boolean {
  for (let item = 0; item < technic.count; item++) {
    if (technic.kind[item] === TECHNIC_HOLE) return true;
  }
  return false;
}
