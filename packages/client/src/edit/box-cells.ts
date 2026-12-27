const BOX_FLOATS = 4;
const CELL_EXTENTS = 4;
const FEWEST_SLOTS = 16;
const X_MIX = 73856093;
const Z_MIX = 19349663;
const NOTHING_LISTED = -1;
const MOST_ROUNDS = 0x3fffffff;

export interface IdSink {
  clear(): void;
  push(id: number): void;
}

export class BoxCells {
  private readonly boxes: Float64Array;
  private readonly cell: number;
  private readonly starts: Int32Array;
  private readonly listed: Int32Array;

  constructor(boxes: Float64Array) {
    this.boxes = boxes;
    let extent = 0;
    for (let at = 0; at < boxes.length; at += BOX_FLOATS) {
      extent = Math.max(
        extent,
        (boxes[at + 2] ?? 0) - (boxes[at] ?? 0),
        (boxes[at + 3] ?? 0) - (boxes[at + 1] ?? 0),
      );
    }
    this.cell = extent > 0 ? CELL_EXTENTS * extent : 1;
    let slots = FEWEST_SLOTS;
    while (slots < this.count) slots *= 2;
    const last = new Int32Array(slots).fill(NOTHING_LISTED);
    const starts = new Int32Array(slots + 1);
    this.eachSlot(last, (slot) => {
      starts[slot + 1] = (starts[slot + 1] ?? 0) + 1;
    });
    for (let slot = 0; slot < slots; slot++) {
      starts[slot + 1] = (starts[slot + 1] ?? 0) + (starts[slot] ?? 0);
    }
    const listed = new Int32Array(starts[slots] ?? 0);
    const next = starts.slice(0, slots);
    this.eachSlot(last.fill(NOTHING_LISTED), (slot, id) => {
      const at = next[slot] ?? 0;
      listed[at] = id;
      next[slot] = at + 1;
    });
    this.starts = starts;
    this.listed = listed;
  }

  get count(): number {
    return this.boxes.length / BOX_FLOATS;
  }

  near(box: Float64Array, out: IdSink): void {
    out.clear();
    const { boxes, cell, starts, listed } = this;
    const minX = box[0] ?? 0;
    const minZ = box[1] ?? 0;
    const maxX = box[2] ?? 0;
    const maxZ = box[3] ?? 0;
    const fromX = Math.floor(minX / cell);
    const fromZ = Math.floor(minZ / cell);
    const toX = Math.floor(maxX / cell);
    const toZ = Math.floor(maxZ / cell);
    if (!((toX - fromX + 1) * (toZ - fromZ + 1) <= this.count)) {
      for (let id = 0; id < this.count; id++) {
        const at = id * BOX_FLOATS;
        if (
          (boxes[at] ?? 0) <= maxX &&
          minX <= (boxes[at + 2] ?? 0) &&
          (boxes[at + 1] ?? 0) <= maxZ &&
          minZ <= (boxes[at + 3] ?? 0)
        ) {
          out.push(id);
        }
      }
      return;
    }
    const mask = starts.length - 2;
    for (let z = fromZ; z <= toZ; z++) {
      for (let x = fromX; x <= toX; x++) {
        const slot = slotOf(x, z, mask);
        const end = starts[slot + 1] ?? 0;
        for (let k = starts[slot] ?? 0; k < end; k++) {
          const id = listed[k] ?? 0;
          const at = id * BOX_FLOATS;
          if (
            !(
              (boxes[at] ?? 0) <= maxX &&
              minX <= (boxes[at + 2] ?? 0) &&
              (boxes[at + 1] ?? 0) <= maxZ &&
              minZ <= (boxes[at + 3] ?? 0)
            )
          ) {
            continue;
          }
          if (Math.max(fromX, Math.floor((boxes[at] ?? 0) / cell)) !== x) continue;
          if (Math.max(fromZ, Math.floor((boxes[at + 1] ?? 0) / cell)) !== z) continue;
          out.push(id);
        }
      }
    }
  }

  private eachSlot(last: Int32Array, visit: (slot: number, id: number) => void): void {
    const { boxes, cell } = this;
    const mask = last.length - 1;
    for (let id = 0; id < this.count; id++) {
      const at = id * BOX_FLOATS;
      const toX = Math.floor((boxes[at + 2] ?? 0) / cell);
      const toZ = Math.floor((boxes[at + 3] ?? 0) / cell);
      for (let z = Math.floor((boxes[at + 1] ?? 0) / cell); z <= toZ; z++) {
        for (let x = Math.floor((boxes[at] ?? 0) / cell); x <= toX; x++) {
          const slot = slotOf(x, z, mask);
          if (last[slot] === id) continue;
          last[slot] = id;
          visit(slot, id);
        }
      }
    }
  }
}

export class IdMarks {
  private marks = new Int32Array(0);
  private round = 0;

  begin(count: number): void {
    if (this.marks.length < count) {
      this.marks = new Int32Array(Math.max(count, 2 * this.marks.length));
      this.round = 0;
    } else if (this.round === MOST_ROUNDS) {
      this.marks.fill(0);
      this.round = 0;
    }
    this.round++;
  }

  mark(id: number, value: boolean): void {
    this.marks[id] = 2 * this.round + (value ? 1 : 0);
  }

  known(id: number): boolean {
    return (this.marks[id] ?? 0) >> 1 === this.round;
  }

  has(id: number): boolean {
    return this.marks[id] === 2 * this.round + 1;
  }
}

function slotOf(x: number, z: number, mask: number): number {
  return (Math.imul(x, X_MIX) ^ Math.imul(z, Z_MIX)) & mask;
}
