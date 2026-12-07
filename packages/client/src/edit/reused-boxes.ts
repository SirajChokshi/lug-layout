import type { WorldBox } from "@brr/render";
import { BOX_FLOATS, type LocalBox } from "./local-box.ts";
import { posedBoxInto } from "./placed-chunks.ts";

class PooledBox implements WorldBox {
  minX = Number.NaN;
  minY = Number.NaN;
  minZ = Number.NaN;
  maxX = Number.NaN;
  maxY = Number.NaN;
  maxZ = Number.NaN;

  readFrom(values: Float64Array): void {
    this.minX = values[0] ?? 0;
    this.minY = values[1] ?? 0;
    this.minZ = values[2] ?? 0;
    this.maxX = values[3] ?? 0;
    this.maxY = values[4] ?? 0;
    this.maxZ = values[5] ?? 0;
  }
}

export class ReusedBoxes {
  private readonly pool: PooledBox[] = [];
  private readonly shown: WorldBox[] = [];
  private readonly posed = new Float64Array(BOX_FLOATS);
  private pooled = 0;
  private count = 0;

  begin(): void {
    this.pooled = 0;
    this.count = 0;
  }

  addPosed(box: LocalBox, x: number, z: number, yLdu: number, rot: number): void {
    posedBoxInto(box, x, z, yLdu, rot, this.posed);
    let reused = this.pool[this.pooled];
    if (!reused) {
      reused = new PooledBox();
      this.pool.push(reused);
    }
    this.pooled++;
    reused.readFrom(this.posed);
    this.put(reused);
  }

  add(box: WorldBox): void {
    this.put(box);
  }

  end(): ReadonlyArray<WorldBox> {
    if (this.shown.length !== this.count) this.shown.length = this.count;
    return this.shown;
  }

  private put(box: WorldBox): void {
    if (this.count < this.shown.length) this.shown[this.count] = box;
    else this.shown.push(box);
    this.count++;
  }
}
