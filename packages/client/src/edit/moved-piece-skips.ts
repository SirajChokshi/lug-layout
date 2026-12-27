import { BoxCells, IdMarks } from "./box-cells.ts";

const BOX_FLOATS = 4;
const FARTHEST_LDU = 2 ** 30;

interface SkipList {
  readonly ids: Int32Array;
  readonly length: number;
  clear(): void;
  push(id: number): void;
}

export class MovedPieceSkips {
  private readonly skipped: Uint8Array;
  private readonly cells: BoxCells | null;

  constructor(count: number, skipped: ArrayLike<number>, boxes: () => Float64Array) {
    this.skipped = new Uint8Array(count);
    let left = count;
    for (let k = 0; k < skipped.length; k++) {
      const id = skipped[k] ?? -1;
      if (this.skipped[id] !== 0) continue;
      this.skipped[id] = 1;
      left--;
    }
    this.cells = left > 0 ? new BoxCells(boxes()) : null;
  }

  covers(count: number): boolean {
    return this.skipped.length === count;
  }

  gather(box: Float64Array, out: SkipList): void {
    if (this.cells === null) out.clear();
    else this.cells.near(box, out);
  }

  skips(id: number): boolean {
    return this.skipped[id] === 1;
  }
}

export class NearbySkips {
  private readonly box = new Float64Array(BOX_FLOATS);
  private readonly passed = new IdMarks();
  private count = 0;
  private seen = 0;

  constructor(private readonly nearby: SkipList) {}

  gather(
    moved: MovedPieceSkips,
    count: number,
    box: Float64Array,
    x: number,
    z: number,
    joined: ArrayLike<number>,
    skips: SkipList,
  ): boolean {
    const at = this.box;
    const minX = (box[0] ?? 0) + x;
    const minZ = (box[1] ?? 0) + z;
    const maxX = (box[2] ?? 0) + x;
    const maxZ = (box[3] ?? 0) + z;
    if (
      !moved.covers(count) ||
      !(Math.abs(minX) < FARTHEST_LDU && Math.abs(maxX) < FARTHEST_LDU) ||
      !(Math.abs(minZ) < FARTHEST_LDU && Math.abs(maxZ) < FARTHEST_LDU) ||
      minX > maxX ||
      minZ > maxZ
    ) {
      return false;
    }
    at[0] = minX;
    at[1] = minZ;
    at[2] = maxX;
    at[3] = maxZ;
    const { nearby, passed } = this;
    moved.gather(at, nearby);
    skips.clear();
    this.seen = 0;
    if (nearby.length === 0) return true;
    this.count = count;
    passed.begin(count);
    for (let k = 0; k < joined.length; k++) this.pass(joined[k] ?? -1);
    for (let k = 0; k < nearby.length; k++) {
      const id = nearby.ids[k] ?? -1;
      if (!moved.skips(id)) continue;
      skips.push(id);
      this.pass(id);
    }
    this.seen = skips.length;
    return true;
  }

  anyLeft(skips: SkipList): boolean {
    const { nearby, passed } = this;
    for (; this.seen < skips.length; this.seen++) this.pass(skips.ids[this.seen] ?? -1);
    for (let k = 0; k < nearby.length; k++) {
      if (!passed.has(nearby.ids[k] ?? -1)) return true;
    }
    return false;
  }

  private pass(id: number): void {
    if (id >= 0 && id < this.count) this.passed.mark(id, true);
  }
}
