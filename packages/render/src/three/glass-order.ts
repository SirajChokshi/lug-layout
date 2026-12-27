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
  private readonly farthestFirst: Uint16Array;
  private readonly farness: Float64Array;
  private readonly placed: Uint8Array;
  private readonly faces: ReadonlyArray<Float64Array>;
  private readonly passed = new Int32Array(AXES).fill(-2);
  private readonly eye = new Float64Array(AXES);
  private slot = 0;
  private changed = false;

  constructor(
    private readonly boxes: Float32Array,
    readonly items: number,
  ) {
    this.drawn = new Uint16Array(items);
    this.farthestFirst = Uint16Array.from({ length: items }, (_, item) => item);
    this.farness = new Float64Array(items);
    this.placed = new Uint8Array(items);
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
    this.sortByFarness();
    this.placed.fill(0);
    this.slot = 0;
    this.changed = false;
    for (let i = 0; i < this.items; i++) this.placeBehindFirst(this.farthestFirst[i] ?? 0);
    return this.changed;
  }

  private placeBehindFirst(item: number): void {
    const { items, placed, drawn } = this;
    if (placed[item] === 1) return;
    placed[item] = 1;
    for (let i = 0; i < items; i++) {
      const other = this.farthestFirst[i] ?? 0;
      if (placed[other] === 0 && earlier[other * items + item] === 1) this.placeBehindFirst(other);
    }
    if (drawn[this.slot] !== item) {
      drawn[this.slot] = item;
      this.changed = true;
    }
    this.slot++;
  }

  private sortByFarness(): void {
    const { items, farthestFirst, farness } = this;
    for (let item = 0; item < items; item++) farness[item] = this.farnessOf(item);
    for (let i = 1; i < items; i++) {
      const item = farthestFirst[i] ?? 0;
      const far = farness[item] ?? 0;
      let at = i;
      for (; at > 0 && (farness[farthestFirst[at - 1] ?? 0] ?? 0) < far; at--) {
        farthestFirst[at] = farthestFirst[at - 1] ?? 0;
      }
      farthestFirst[at] = item;
    }
  }

  private farnessOf(item: number): number {
    const { boxes, eye } = this;
    let farness = 0;
    for (let axis = 0; axis < AXES; axis++) {
      const at = eye[axis] ?? 0;
      if (Number.isNaN(at)) continue;
      const low = boxes[item * BOX_FLOATS + axis] ?? 0;
      const middle = (low + (boxes[item * BOX_FLOATS + AXES + axis] ?? 0)) / 2;
      farness += Number.isFinite(at) ? (middle - at) ** 2 : -Math.sign(at) * middle;
    }
    return farness;
  }

  private compareAll(): void {
    const { items } = this;
    if (earlier.length < items * items) earlier = new Uint8Array(items * items);
    for (let a = 0; a < items; a++) {
      earlier[a * items + a] = 0;
      for (let b = a + 1; b < items; b++) {
        const first = this.hidden(a, b);
        earlier[a * items + b] = first === FIRST ? 1 : 0;
        earlier[b * items + a] = first === SECOND ? 1 : 0;
      }
    }
  }

  private hidden(a: number, b: number): number {
    const { boxes, eye } = this;
    let mostApart = Number.NEGATIVE_INFINITY;
    let hiddenOnMostApart = 0;
    let apart = false;
    let hidden = 0;
    for (let axis = 0; axis < AXES; axis++) {
      const aLow = boxes[a * BOX_FLOATS + axis] ?? 0;
      const aHigh = boxes[a * BOX_FLOATS + AXES + axis] ?? 0;
      const bLow = boxes[b * BOX_FLOATS + axis] ?? 0;
      const bHigh = boxes[b * BOX_FLOATS + AXES + axis] ?? 0;
      const between = bLow + bHigh - aLow - aHigh;
      const aBelow = between >= 0;
      const at = eye[axis] ?? 0;
      const seenFromAbove = at >= (aBelow ? bLow : aLow);
      const seenFromBelow = at < (aBelow ? aHigh : bHigh);
      const behind =
        seenFromAbove === seenFromBelow ? 0 : seenFromAbove === aBelow ? FIRST : SECOND;
      const apartness = Math.abs(between) / (aHigh - aLow + bHigh - bLow);
      if (apartness > mostApart) {
        mostApart = apartness;
        hiddenOnMostApart = behind;
      }
      if ((aBelow ? bLow - aHigh : aLow - bHigh) < -TOUCHING_LDU) continue;
      if (behind === 0) return 0;
      if (apart && behind !== hidden) return 0;
      apart = true;
      hidden = behind;
    }
    return apart ? hidden : hiddenOnMostApart;
  }
}
