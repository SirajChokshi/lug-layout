import { IntKeyMap, MISSING } from "./int-key-map.ts";

const WORD_BITS = 32;
const WORD_SHIFT = 5;
const WORD_MASK = WORD_BITS - 1;
const TILE_ROW_SHIFT = 5;
const TILE_ROWS = 1 << TILE_ROW_SHIFT;
const TILE_ROW_MASK = TILE_ROWS - 1;
const TILE_CELLS = WORD_BITS * TILE_ROWS;
const MAX_STACKED = 255;
const GROWTH_MARGIN_TILES = 4;
const NO_TILE = -1;
const NO_WORD = -1;
const MIXED_TILE = -2;
const INITIAL_STACK_ENTRIES = 16;

export const NO_OWNER = -1;
export const STACKED_OWNERS = -2;
export const MOST_STACKED_OWNERS = MAX_STACKED;

export function popcount32(value: number): number {
  let v = value - ((value >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

export class StudLevel {
  private tileX0 = 0;
  private tileZ0 = 0;
  private tilesW = 0;
  private tilesD = 0;
  private slotOf = new Int32Array(0);
  private bits = new Uint32Array(0);
  private stacked = new Uint8Array(0);
  private tileOwner = new Int32Array(0);
  private tileFill = new Int32Array(0);
  private cellOwners: Array<Int32Array | undefined> = [];
  private readonly stackHead = new IntKeyMap(1);
  private readonly stackKey = new Int32Array(1);
  private stackOwner = new Int32Array(INITIAL_STACK_ENTRIES);
  private stackNext = new Int32Array(INITIAL_STACK_ENTRIES);
  private stackEntries = 0;
  private freeStackEntry = MISSING;
  private slots = 0;
  private reachedMinX = Infinity;
  private reachedMinZ = Infinity;
  private reachedMaxX = -Infinity;
  private reachedMaxZ = -Infinity;

  add(cellX: number, cellZ: number, owner: number): void {
    const slot = this.ensureTile(cellX >> WORD_SHIFT, cellZ >> TILE_ROW_SHIFT);
    const row = cellZ & TILE_ROW_MASK;
    const bit = cellX & WORD_MASK;
    const cell = slot * TILE_CELLS + row * WORD_BITS + bit;
    const stacked = this.stacked[cell] ?? 0;
    if (stacked === MAX_STACKED) {
      throw new RangeError(`more than ${MAX_STACKED} connectors share cell ${cellX}, ${cellZ}`);
    }
    this.own(slot, cell, stacked, owner);
    this.stacked[cell] = stacked + 1;
    const word = slot * TILE_ROWS + row;
    this.bits[word] = ((this.bits[word] ?? 0) | (1 << bit)) >>> 0;
    this.reachedMinX = Math.min(this.reachedMinX, cellX);
    this.reachedMinZ = Math.min(this.reachedMinZ, cellZ);
    this.reachedMaxX = Math.max(this.reachedMaxX, cellX);
    this.reachedMaxZ = Math.max(this.reachedMaxZ, cellZ);
  }

  remove(cellX: number, cellZ: number, owner: number): void {
    const slot = this.slotAt(cellX >> WORD_SHIFT, cellZ >> TILE_ROW_SHIFT);
    const row = cellZ & TILE_ROW_MASK;
    const bit = cellX & WORD_MASK;
    const cell = slot * TILE_CELLS + row * WORD_BITS + bit;
    const stacked = slot === NO_TILE ? 0 : (this.stacked[cell] ?? 0);
    if (stacked === 0) throw new RangeError(`no connector to remove at cell ${cellX}, ${cellZ}`);
    this.disown(slot, cell, stacked, owner);
    this.stacked[cell] = stacked - 1;
    if (stacked > 1) return;
    const word = slot * TILE_ROWS + row;
    this.bits[word] = ((this.bits[word] ?? 0) & ~(1 << bit)) >>> 0;
  }

  clear(): void {
    this.bits.fill(0, 0, this.slots * TILE_ROWS);
    this.stacked.fill(0, 0, this.slots * TILE_CELLS);
    this.tileOwner.fill(NO_OWNER, 0, this.slots);
    this.tileFill.fill(0, 0, this.slots);
    this.cellOwners.length = 0;
    this.stackHead.clear();
    this.stackEntries = 0;
    this.freeStackEntry = MISSING;
  }

  ownerAt(cellX: number, cellZ: number): number {
    const slot = this.slotAt(cellX >> WORD_SHIFT, cellZ >> TILE_ROW_SHIFT);
    if (slot === NO_TILE) return NO_OWNER;
    const row = cellZ & TILE_ROW_MASK;
    const bit = cellX & WORD_MASK;
    const word = this.bits[slot * TILE_ROWS + row] ?? 0;
    if (((word >>> bit) & 1) === 0) return NO_OWNER;
    const sole = this.tileOwner[slot] ?? NO_OWNER;
    if (sole !== MIXED_TILE) return sole;
    return this.cellOwners[slot]?.[row * WORD_BITS + bit] ?? NO_OWNER;
  }

  stackedOwners(cellX: number, cellZ: number, out: Int32Array): number {
    const slot = this.slotAt(cellX >> WORD_SHIFT, cellZ >> TILE_ROW_SHIFT);
    if (slot === NO_TILE) return 0;
    this.stackKey[0] =
      slot * TILE_CELLS + (cellZ & TILE_ROW_MASK) * WORD_BITS + (cellX & WORD_MASK);
    let count = 0;
    for (
      let e = this.stackHead.get(this.stackKey);
      e !== MISSING;
      e = this.stackNext[e] ?? MISSING
    ) {
      const owner = this.stackOwner[e] ?? NO_OWNER;
      let seen = false;
      for (let k = 0; k < count && !seen; k++) seen = out[k] === owner;
      if (!seen) out[count++] = owner;
    }
    return count;
  }

  countRows(
    raster: Uint32Array,
    offset: number,
    rows: number,
    words: number,
    cellX: number,
    cellZ: number,
  ): number {
    const firstRow = Math.max(0, this.reachedMinZ - cellZ);
    const lastRow = Math.min(rows - 1, this.reachedMaxZ - cellZ);
    const firstWord = Math.max(0, (this.reachedMinX - cellX) >> WORD_SHIFT);
    const lastWord = Math.min(words - 1, (this.reachedMaxX - cellX) >> WORD_SHIFT);
    if (firstRow > lastRow || firstWord > lastWord) return 0;
    const shift = cellX & WORD_MASK;
    const column = (cellX >> WORD_SHIFT) - this.tileX0;
    const bits = this.bits;
    let n = 0;
    for (let j = firstRow; j <= lastRow; j++) {
      const row = cellZ + j;
      const tileRow = (row >> TILE_ROW_SHIFT) - this.tileZ0;
      if (tileRow < 0 || tileRow >= this.tilesD) continue;
      const slotRow = tileRow * this.tilesW;
      const r = row & TILE_ROW_MASK;
      const from = offset + j * words;
      const first = this.wordAt(slotRow, column + firstWord, r);
      let current = first === NO_WORD ? 0 : (bits[first] ?? 0);
      for (let w = firstWord; w <= lastWord; w++) {
        const following = this.wordAt(slotRow, column + w + 1, r);
        const next = following === NO_WORD ? 0 : (bits[following] ?? 0);
        const window = shift === 0 ? current : (current >>> shift) | (next << (WORD_BITS - shift));
        n += popcount32(window & (raster[from + w] ?? 0));
        current = next;
      }
    }
    return n;
  }

  private own(slot: number, cell: number, stacked: number, owner: number): void {
    const fill = this.tileFill[slot] ?? 0;
    this.tileFill[slot] = fill + 1;
    const sole = this.tileOwner[slot] ?? NO_OWNER;
    if (fill === 0) {
      this.tileOwner[slot] = owner;
      return;
    }
    if (sole === owner) return;
    const owners = sole === MIXED_TILE ? this.cellOwnersOf(slot) : this.mixed(slot, sole);
    const local = cell - slot * TILE_CELLS;
    const at = owners[local] ?? NO_OWNER;
    if (stacked === 0) {
      owners[local] = owner;
      return;
    }
    if (at === owner) return;
    if (at !== STACKED_OWNERS) {
      for (let k = 0; k < stacked; k++) this.pushStacked(cell, at);
      owners[local] = STACKED_OWNERS;
    }
    this.pushStacked(cell, owner);
  }

  private disown(slot: number, cell: number, stacked: number, owner: number): void {
    const fill = (this.tileFill[slot] ?? 0) - 1;
    this.tileFill[slot] = fill;
    const sole = this.tileOwner[slot] ?? NO_OWNER;
    if (sole !== MIXED_TILE) {
      if (sole !== owner) throw new RangeError(`placement ${owner} has no connector in this tile`);
      if (fill === 0) this.tileOwner[slot] = NO_OWNER;
      return;
    }
    const owners = this.cellOwnersOf(slot);
    const local = cell - slot * TILE_CELLS;
    const at = owners[local] ?? NO_OWNER;
    if (at === STACKED_OWNERS) owners[local] = this.popStacked(cell, owner);
    else if (at !== owner) throw new RangeError(`placement ${owner} has no connector in this cell`);
    else if (stacked === 1) owners[local] = NO_OWNER;
    if (fill > 0) return;
    this.tileOwner[slot] = NO_OWNER;
    this.cellOwners[slot] = undefined;
  }

  private cellOwnersOf(slot: number): Int32Array {
    const owners = this.cellOwners[slot];
    if (!owners) throw new Error(`mixed tile ${slot} has no cell owners`);
    return owners;
  }

  private mixed(slot: number, sole: number): Int32Array {
    const owners = new Int32Array(TILE_CELLS).fill(NO_OWNER);
    const first = slot * TILE_CELLS;
    for (let c = 0; c < TILE_CELLS; c++) if ((this.stacked[first + c] ?? 0) > 0) owners[c] = sole;
    this.cellOwners[slot] = owners;
    this.tileOwner[slot] = MIXED_TILE;
    return owners;
  }

  private pushStacked(cell: number, owner: number): void {
    let entry = this.freeStackEntry;
    if (entry === MISSING) {
      if (this.stackEntries === this.stackOwner.length) this.growStack();
      entry = this.stackEntries++;
    } else {
      this.freeStackEntry = this.stackNext[entry] ?? MISSING;
    }
    this.stackKey[0] = cell;
    this.stackOwner[entry] = owner;
    this.stackNext[entry] = this.stackHead.get(this.stackKey);
    this.stackHead.set(this.stackKey, entry);
  }

  private popStacked(cell: number, owner: number): number {
    this.stackKey[0] = cell;
    const head = this.stackHead.get(this.stackKey);
    let previous = MISSING;
    let entry = head;
    while (entry !== MISSING && this.stackOwner[entry] !== owner) {
      previous = entry;
      entry = this.stackNext[entry] ?? MISSING;
    }
    if (entry === MISSING) throw new RangeError(`placement ${owner} has no connector in this cell`);
    const next = this.stackNext[entry] ?? MISSING;
    if (previous === MISSING) this.stackHead.set(this.stackKey, next);
    else this.stackNext[previous] = next;
    this.freeEntry(entry);
    const first = previous === MISSING ? next : head;
    const only = this.stackOwner[first] ?? NO_OWNER;
    for (let e = first; e !== MISSING; e = this.stackNext[e] ?? MISSING) {
      if (this.stackOwner[e] !== only) return STACKED_OWNERS;
    }
    for (let e = first; e !== MISSING;) {
      const after = this.stackNext[e] ?? MISSING;
      this.freeEntry(e);
      e = after;
    }
    this.stackHead.set(this.stackKey, MISSING);
    return first === MISSING ? NO_OWNER : only;
  }

  private freeEntry(entry: number): void {
    this.stackNext[entry] = this.freeStackEntry;
    this.freeStackEntry = entry;
  }

  private growStack(): void {
    const capacity = this.stackOwner.length * 2;
    const owner = new Int32Array(capacity);
    owner.set(this.stackOwner);
    this.stackOwner = owner;
    const next = new Int32Array(capacity);
    next.set(this.stackNext);
    this.stackNext = next;
  }

  private wordAt(slotRow: number, column: number, row: number): number {
    if (column < 0 || column >= this.tilesW) return NO_WORD;
    const slot = this.slotOf[slotRow + column] ?? NO_TILE;
    return slot === NO_TILE ? NO_WORD : slot * TILE_ROWS + row;
  }

  private slotAt(tileX: number, tileZ: number): number {
    const x = tileX - this.tileX0;
    const z = tileZ - this.tileZ0;
    if (x < 0 || z < 0 || x >= this.tilesW || z >= this.tilesD) return NO_TILE;
    return this.slotOf[z * this.tilesW + x] ?? NO_TILE;
  }

  private ensureTile(tileX: number, tileZ: number): number {
    const existing = this.slotAt(tileX, tileZ);
    if (existing !== NO_TILE) return existing;
    if (
      tileX < this.tileX0 ||
      tileZ < this.tileZ0 ||
      tileX >= this.tileX0 + this.tilesW ||
      tileZ >= this.tileZ0 + this.tilesD
    ) {
      this.growGrid(tileX, tileZ);
    }
    if ((this.slots + 1) * TILE_ROWS > this.bits.length) this.growSlots();
    const slot = this.slots++;
    this.slotOf[(tileZ - this.tileZ0) * this.tilesW + (tileX - this.tileX0)] = slot;
    this.tileOwner[slot] = NO_OWNER;
    this.tileFill[slot] = 0;
    return slot;
  }

  private growGrid(tileX: number, tileZ: number): void {
    const empty = this.tilesW === 0;
    const x0 = Math.min(empty ? tileX : this.tileX0, tileX - GROWTH_MARGIN_TILES);
    const z0 = Math.min(empty ? tileZ : this.tileZ0, tileZ - GROWTH_MARGIN_TILES);
    const x1 = Math.max(empty ? tileX : this.tileX0 + this.tilesW, tileX + GROWTH_MARGIN_TILES + 1);
    const z1 = Math.max(empty ? tileZ : this.tileZ0 + this.tilesD, tileZ + GROWTH_MARGIN_TILES + 1);
    const width = x1 - x0;
    const slotOf = new Int32Array(width * (z1 - z0)).fill(NO_TILE);
    for (let z = 0; z < this.tilesD; z++) {
      const to = (z + this.tileZ0 - z0) * width + (this.tileX0 - x0);
      slotOf.set(this.slotOf.subarray(z * this.tilesW, (z + 1) * this.tilesW), to);
    }
    this.slotOf = slotOf;
    this.tileX0 = x0;
    this.tileZ0 = z0;
    this.tilesW = width;
    this.tilesD = z1 - z0;
  }

  private growSlots(): void {
    const slots = Math.max(1, (this.bits.length / TILE_ROWS) * 2);
    const bits = new Uint32Array(slots * TILE_ROWS);
    bits.set(this.bits);
    this.bits = bits;
    const stacked = new Uint8Array(slots * TILE_CELLS);
    stacked.set(this.stacked);
    this.stacked = stacked;
    const tileOwner = new Int32Array(slots);
    tileOwner.set(this.tileOwner);
    this.tileOwner = tileOwner;
    const tileFill = new Int32Array(slots);
    tileFill.set(this.tileFill);
    this.tileFill = tileFill;
  }
}
