export const NO_ID = -1;
const HASH_MULTIPLIER = 0x9e3779b1;
const LIVE_LIMIT = 0.5;
const SLOT_EMPTY = 0;
const SLOT_LIVE = 1;

export class IdTable {
  private keys: Int32Array;
  private rows: Int32Array;
  private state: Uint8Array;
  private live = 0;

  constructor(slots: number) {
    this.keys = new Int32Array(slots);
    this.rows = new Int32Array(slots);
    this.state = new Uint8Array(slots);
  }

  private home(key: number, slots: number): number {
    return (Math.imul(key, HASH_MULTIPLIER) >>> 0) & (slots - 1);
  }

  private slotOf(key: number): number {
    const slots = this.state.length;
    for (let i = this.home(key, slots), probes = 0; probes < slots; probes++) {
      if (this.state[i] === SLOT_EMPTY) return NO_ID;
      if (this.keys[i] === key) return i;
      i = (i + 1) & (slots - 1);
    }
    return NO_ID;
  }

  get(key: number): number {
    const slot = this.slotOf(key);
    return slot === NO_ID ? NO_ID : (this.rows[slot] ?? NO_ID);
  }

  set(key: number, row: number): void {
    if (this.live + 1 > this.state.length * LIVE_LIMIT) this.resize(this.state.length * 2);
    this.insert(key, row);
  }

  delete(key: number): void {
    let hole = this.slotOf(key);
    if (hole === NO_ID) return;
    const slots = this.state.length;
    const mask = slots - 1;
    for (let next = (hole + 1) & mask; this.state[next] === SLOT_LIVE; next = (next + 1) & mask) {
      const nextKey = this.keys[next] ?? 0;
      const fromHome = (next - this.home(nextKey, slots)) & mask;
      if (fromHome < ((next - hole) & mask)) continue;
      this.keys[hole] = nextKey;
      this.rows[hole] = this.rows[next] ?? NO_ID;
      hole = next;
    }
    this.state[hole] = SLOT_EMPTY;
    this.live--;
  }

  clear(): void {
    this.state.fill(SLOT_EMPTY);
    this.live = 0;
  }

  private insert(key: number, row: number): void {
    const slots = this.state.length;
    for (let i = this.home(key, slots), probes = 0; probes < slots; probes++) {
      if (this.state[i] === SLOT_EMPTY) {
        this.keys[i] = key;
        this.rows[i] = row;
        this.state[i] = SLOT_LIVE;
        this.live++;
        return;
      }
      if (this.keys[i] === key) {
        this.rows[i] = row;
        return;
      }
      i = (i + 1) & (slots - 1);
    }
    throw new Error("id table is full");
  }

  private resize(slots: number): void {
    const keys = this.keys;
    const rows = this.rows;
    const state = this.state;
    this.keys = new Int32Array(slots);
    this.rows = new Int32Array(slots);
    this.state = new Uint8Array(slots);
    this.live = 0;
    for (let i = 0; i < state.length; i++) {
      if (state[i] === SLOT_LIVE) this.insert(keys[i] ?? 0, rows[i] ?? NO_ID);
    }
  }
}
