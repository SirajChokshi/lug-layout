export const BOX_FLOATS = 6;

const AXES = 3;
const TOUCHING_LDU = 0.5;
const FIRST = 1;
const SECOND = 2;

let earlier = new Uint8Array(0);

function facesAlong(boxes: ArrayLike<number>, items: number, axis: number): Float64Array {
  const faces = new Float64Array(2 * items);
  for (let item = 0; item < items; item++) {
    faces[2 * item] = boxes[item * BOX_FLOATS + axis] ?? 0;
    faces[2 * item + 1] = boxes[item * BOX_FLOATS + AXES + axis] ?? 0;
  }
  return faces.toSorted();
}

function facesPassed(faces: Float64Array, eye: number): number {
  if (Number.isNaN(eye)) return -1;
  let low = 0;
  let high = faces.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((faces[middle] ?? 0) <= eye) low = middle + 1;
    else high = middle;
  }
  return low;
}

export class GlassOrder {
  readonly drawn: Uint16Array;
  private readonly waiting: Uint16Array;
  private readonly faces: ReadonlyArray<Float64Array>;
  private readonly passed = new Int32Array(AXES).fill(-2);
  private readonly eye = new Float64Array(AXES);

  constructor(
    private readonly boxes: Float32Array,
    readonly items: number,
  ) {
    this.drawn = new Uint16Array(items);
    this.waiting = new Uint16Array(items);
    this.faces = Array.from({ length: AXES }, (_, axis) => facesAlong(boxes, items, axis));
  }

  seeFrom(x: number, y: number, z: number): boolean {
    const { eye } = this;
    eye[0] = x;
    eye[1] = y;
    eye[2] = z;
    let moved = false;
    for (let axis = 0; axis < AXES; axis++) {
      const faces = this.faces[axis];
      if (!faces) continue;
      const passed = facesPassed(faces, eye[axis] ?? 0);
      if (this.passed[axis] === passed) continue;
      this.passed[axis] = passed;
      moved = true;
    }
    return moved && this.reorder();
  }

  private reorder(): boolean {
    this.compareAll();
    const { items, drawn, waiting } = this;
    let changed = false;
    for (let slot = 0; slot < items; slot++) {
      const item = this.nextDrawn();
      waiting[item] = items;
      for (let other = 0; other < items; other++) {
        if (earlier[item * items + other] === 1 && (waiting[other] ?? 0) < items) {
          waiting[other] = (waiting[other] ?? 0) - 1;
        }
      }
      if (drawn[slot] === item) continue;
      drawn[slot] = item;
      changed = true;
    }
    return changed;
  }

  private nextDrawn(): number {
    const { items, waiting } = this;
    let next = 0;
    for (let item = 1; item < items; item++) {
      if ((waiting[item] ?? 0) < (waiting[next] ?? 0)) next = item;
    }
    return next;
  }

  private compareAll(): void {
    const { items, waiting } = this;
    if (earlier.length < items * items) earlier = new Uint8Array(items * items);
    waiting.fill(0);
    for (let a = 0; a < items; a++) {
      earlier[a * items + a] = 0;
      for (let b = a + 1; b < items; b++) {
        const first = this.hidden(a, b);
        earlier[a * items + b] = first === FIRST ? 1 : 0;
        earlier[b * items + a] = first === SECOND ? 1 : 0;
        if (first === FIRST) waiting[b] = (waiting[b] ?? 0) + 1;
        if (first === SECOND) waiting[a] = (waiting[a] ?? 0) + 1;
      }
    }
  }

  private hidden(a: number, b: number): number {
    const { boxes, eye } = this;
    let widest = Number.NEGATIVE_INFINITY;
    let hiddenOnWidest = 0;
    let apart = false;
    let hidden = 0;
    for (let axis = 0; axis < AXES; axis++) {
      const aLow = boxes[a * BOX_FLOATS + axis] ?? 0;
      const aHigh = boxes[a * BOX_FLOATS + AXES + axis] ?? 0;
      const bLow = boxes[b * BOX_FLOATS + axis] ?? 0;
      const bHigh = boxes[b * BOX_FLOATS + AXES + axis] ?? 0;
      const aBelow = bLow - aHigh >= aLow - bHigh;
      const gap = aBelow ? bLow - aHigh : aLow - bHigh;
      const at = eye[axis] ?? 0;
      const seenFromAbove = at >= (aBelow ? bLow : aLow);
      const seenFromBelow = at < (aBelow ? aHigh : bHigh);
      const behind =
        seenFromAbove === seenFromBelow ? 0 : seenFromAbove === aBelow ? FIRST : SECOND;
      if (gap > widest) {
        widest = gap;
        hiddenOnWidest = behind;
      }
      if (gap < -TOUCHING_LDU) continue;
      if (behind === 0) return 0;
      if (apart && behind !== hidden) return 0;
      apart = true;
      hidden = behind;
    }
    return apart ? hidden : hiddenOnWidest;
  }
}
