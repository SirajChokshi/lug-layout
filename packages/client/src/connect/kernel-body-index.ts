import {
  NO_OVERLAP,
  VOLUME_CELL_WORDS,
  VOLUME_HIT_WORDS,
  VOLUME_PAIR_WORDS,
  type CellVolumes,
  type LatticePose,
  type LayoutKernel,
  type OverlapHit,
  type NearFootprints,
  type OwnerFilter,
  type OwnerSkip,
  type PairExcuse,
  type PartOverlaps,
  type PlacedPartVisitor,
} from "@brr/domain";
import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { BodyExemptions, HeldCells, IBodyIndex, TableCellCovered } from "./body-index.ts";

const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const HIT_OWNER = 0;
const HIT_INSTANCE = 1;
const HIT_BOTTOM = 2;
const HIT_TOP = 3;
const HIT_CELL_X = 4;
const HIT_CELL_Z = 5;
const HIT_CANDIDATE = 6;
const HIT_CANDIDATE_BOTTOM = 7;
const HIT_CANDIDATE_TOP = 8;
const HIT_WROTE = 9;
const DEFERRED_WORDS = 4;
const ZONE_WORDS = 5;
const PAIR_OWNER = 0;
const PAIR_HELD_INSTANCE = 1;
const PAIR_PLACED_INSTANCE = 2;
const PAIR_HELD_BOX = 3;
const PAIR_PLACED_BOX = 7;
const PAIR_BOTTOM = 11;
const PAIR_TOP = 12;
const PAIR_HIT = 13;
const PART_ROW_OWNER = 0;
const PART_ROW_COUNT = 1;
const PART_ROW_HEADER = 2;
const PART_PAIR_WORDS = 2;
const FOOTPRINT_WORDS = 5;
const FOOTPRINT_OWNER = 0;
const FOOTPRINT_X0 = 1;
const FOOTPRINT_Z0 = 2;
const FOOTPRINT_X1 = 3;
const FOOTPRINT_Z1 = 4;
const REGION_X0 = 0;
const REGION_Y0 = 1;
const REGION_Z0 = 2;
const REGION_X1 = 3;
const REGION_Y1 = 4;
const REGION_Z1 = 5;
const REGION_FLOATS = 6;
const BOX_X0 = 0;
const BOX_Z0 = 1;
const BOX_X1 = 2;
const BOX_Z1 = 3;

function writePairHit(view: Int32Array, at: number, out: OverlapHit): void {
  out.instance = view[at + PAIR_HIT] ?? 0;
  out.bottomLdu = (view[at + PAIR_HIT + 1] ?? 0) / SIXTEENTHS_PER_LDU;
  out.topLdu = (view[at + PAIR_HIT + 2] ?? 0) / SIXTEENTHS_PER_LDU;
  out.candidateInstance = view[at + PAIR_HIT + 3] ?? 0;
  out.candidateBottomLdu = (view[at + PAIR_HIT + 4] ?? 0) / SIXTEENTHS_PER_LDU;
  out.candidateTopLdu = (view[at + PAIR_HIT + 5] ?? 0) / SIXTEENTHS_PER_LDU;
}

export class KernelBodyIndex implements IBodyIndex {
  private readonly world: number;
  private readonly keys = new WeakMap<CellVolumes, number>();
  private readonly released: FinalizationRegistry<number>;
  private readonly region = new Float64Array(REGION_FLOATS);
  private nextKey = 1;
  private hintWords = new Uint32Array(0);
  private exemptionWords = new Uint32Array(0);
  private pairs = new Int32Array(0);

  constructor(private readonly kernel: LayoutKernel) {
    this.world = kernel.volumesNew();
    this.released = new FinalizationRegistry((key) => kernel.volumesUnload(this.world, key));
  }

  add(placement: number, local: CellVolumes, pose: LatticePose): void {
    this.kernel.volumesAdd(this.world, placement, this.keyOf(local), pose);
  }

  remove(placement: number): void {
    this.kernel.volumesRemove(this.world, placement);
  }

  clear(): void {
    this.kernel.volumesClear(this.world);
  }

  firstOverlapFrom(held: HeldCells, exempt: BodyExemptions, out: OverlapHit): number {
    this.stageExemptions(exempt);
    const key = this.keyOf(held.local);
    const at = this.kernel.volumesFirstOverlap(
      this.world,
      key,
      held.pose,
      exempt.moving,
      NO_OVERLAP,
      null,
    );
    this.readOverlap(at, exempt, out);
    return at;
  }

  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    exempt: BodyExemptions,
    out: OverlapHit,
  ): number {
    if (this.hintWords.length !== hints.length) this.hintWords = new Uint32Array(hints.length);
    for (let h = 0; h < hints.length; h++) this.hintWords[h] = hints[h] ?? NO_OVERLAP;
    this.stageExemptions(exempt);
    const key = this.keyOf(held.local);
    const at = this.kernel.volumesFirstOverlap(
      this.world,
      key,
      held.pose,
      exempt.moving,
      NO_OVERLAP,
      this.hintWords,
    );
    this.readOverlap(at, exempt, out);
    return at;
  }

  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: OverlapHit,
  ): boolean {
    const count = this.pairsAt(held, cellX, cellZ, heldCell);
    const view = this.pairs;
    let owner = Number.NaN;
    for (let p = 0; p < count; p++) {
      const at = p * VOLUME_PAIR_WORDS;
      const here = view[at + PAIR_OWNER] ?? 0;
      if (here === owner) continue;
      owner = here;
      writePairHit(view, at, out);
      if (ignore(owner, cellX, cellZ, heldCell)) continue;
      out.owner = owner;
      return true;
    }
    return false;
  }

  firstUnexcusedOverlap(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    owner: number,
    excuse: PairExcuse,
    out: OverlapHit,
  ): boolean {
    const count = this.pairsAt(held, cellX, cellZ, heldCell);
    for (let p = 0; p < count; p++) {
      const at = p * VOLUME_PAIR_WORDS;
      if (this.pairs[at + PAIR_OWNER] !== owner) continue;
      if (this.excused(excuse, at, cellX, cellZ)) continue;
      writePairHit(this.pairs, at, out);
      out.owner = owner;
      return true;
    }
    return false;
  }

  firstUnexcusedOverlapExcept(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    excuse: PairExcuse,
    out: OverlapHit,
  ): boolean {
    const count = this.pairsAt(held, cellX, cellZ, heldCell);
    let owner = Number.NaN;
    let ignored = false;
    for (let p = 0; p < count; p++) {
      const at = p * VOLUME_PAIR_WORDS;
      const here = this.pairs[at + PAIR_OWNER] ?? 0;
      if (here !== owner) {
        owner = here;
        ignored = ignore(owner, cellX, cellZ, heldCell);
      }
      if (ignored || this.excused(excuse, at, cellX, cellZ)) continue;
      writePairHit(this.pairs, at, out);
      out.owner = owner;
      return true;
    }
    return false;
  }

  restingOn(held: HeldCells, moving: number): number[] {
    const owners: number[] = [];
    this.restingOnInto(held, moving, owners);
    return owners;
  }

  restingOnInto(held: HeldCells, moving: number, out: number[]): number {
    const count = this.kernel.volumesRestingOn(
      this.world,
      this.keyOf(held.local),
      held.pose,
      moving,
    );
    const rows = this.kernel.rows(count);
    for (let i = 0; i < count; i++) out[i] = rows[i] ?? 0;
    return count;
  }

  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean {
    const posed = held.posed;
    const key = this.keyOf(held.local);
    let from = 0;
    let next: number;
    do {
      next = this.kernel.volumesStandingCell(this.world, key, held.pose, standing, tableLdu, from);
      const end = next === NO_OVERLAP ? posed.count : next + 1;
      for (let c = from; c < end; c++) {
        const bottom = posed.bottomLdu[c] ?? 0;
        if (bottom > tableLdu || (posed.topLdu[c] ?? 0) <= bottom) continue;
        const uncovered = !covered(posed.cellX[c] ?? 0, posed.cellZ[c] ?? 0);
        if (uncovered && c === next) return true;
      }
      from = next + 1;
    } while (next !== NO_OVERLAP);
    return false;
  }

  overlappingParts(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PartOverlaps,
  ): void {
    const words = this.kernel.volumesOverlappingParts(
      this.world,
      this.keyOf(held.local),
      held.pose,
      cellX,
      cellZ,
      heldCell,
    );
    const rows = this.kernel.rows(words);
    let at = 0;
    while (at < words) {
      const owner = rows[at + PART_ROW_OWNER] ?? 0;
      const first = at + PART_ROW_HEADER;
      at = first + (rows[at + PART_ROW_COUNT] ?? 0) * PART_PAIR_WORDS;
      if (ignore(owner, cellX, cellZ, heldCell)) continue;
      for (let pair = first; pair < at; pair += PART_PAIR_WORDS) {
        out.add(owner, rows[pair] ?? 0, rows[pair + 1] ?? 0);
      }
    }
  }

  placedPartsAt(
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PlacedPartVisitor,
  ): void {
    const words = this.kernel.volumesPlacedParts(this.world, cellX, cellZ);
    const rows = this.kernel.rows(words);
    let at = 0;
    while (at < words) {
      const owner = rows[at + PART_ROW_OWNER] ?? 0;
      const first = at + PART_ROW_HEADER;
      at = first + (rows[at + PART_ROW_COUNT] ?? 0);
      if (ignore(owner, cellX, cellZ, heldCell)) continue;
      for (let part = first; part < at; part++) out.part(owner, rows[part] ?? 0);
    }
  }

  footprintsMeeting(
    cellX0: number,
    cellZ0: number,
    cellX1: number,
    cellZ1: number,
    skip: OwnerSkip,
    out: NearFootprints,
  ): void {
    out.clear();
    if (cellX1 < cellX0 || cellZ1 < cellZ0) return;
    const count = this.kernel.volumesFootprintsMeeting(this.world, cellX0, cellZ0, cellX1, cellZ1);
    const rows = this.kernel.rows(count * FOOTPRINT_WORDS);
    for (let at = 0; at < count * FOOTPRINT_WORDS; at += FOOTPRINT_WORDS) {
      if (skip(rows[at + FOOTPRINT_OWNER] ?? 0)) continue;
      out.add(
        rows[at + FOOTPRINT_X0] ?? 0,
        rows[at + FOOTPRINT_Z0] ?? 0,
        rows[at + FOOTPRINT_X1] ?? 0,
        rows[at + FOOTPRINT_Z1] ?? 0,
      );
    }
  }

  private pairsAt(held: HeldCells, cellX: number, cellZ: number, heldCell: number): number {
    const count = this.kernel.volumesPairs(
      this.world,
      this.keyOf(held.local),
      held.pose,
      cellX,
      cellZ,
      heldCell,
    );
    const words = count * VOLUME_PAIR_WORDS;
    if (this.pairs.length < words) this.pairs = new Int32Array(words);
    const rows = this.kernel.rows(words);
    for (let w = 0; w < words; w++) this.pairs[w] = rows[w] ?? 0;
    return count;
  }

  private excused(excuse: PairExcuse, at: number, cellX: number, cellZ: number): boolean {
    const view = this.pairs;
    const x = cellX * CELL_SIXTEENTHS;
    const z = cellZ * CELL_SIXTEENTHS;
    const held = at + PAIR_HELD_BOX;
    const placed = at + PAIR_PLACED_BOX;
    const region = this.region;
    region[REGION_X0] =
      (x + Math.max(view[held + BOX_X0] ?? 0, view[placed + BOX_X0] ?? 0)) / SIXTEENTHS_PER_LDU;
    region[REGION_Z0] =
      (z + Math.max(view[held + BOX_Z0] ?? 0, view[placed + BOX_Z0] ?? 0)) / SIXTEENTHS_PER_LDU;
    region[REGION_X1] =
      (x + Math.min(view[held + BOX_X1] ?? 0, view[placed + BOX_X1] ?? 0)) / SIXTEENTHS_PER_LDU;
    region[REGION_Z1] =
      (z + Math.min(view[held + BOX_Z1] ?? 0, view[placed + BOX_Z1] ?? 0)) / SIXTEENTHS_PER_LDU;
    region[REGION_Y0] = (view[at + PAIR_BOTTOM] ?? 0) / SIXTEENTHS_PER_LDU;
    region[REGION_Y1] = (view[at + PAIR_TOP] ?? 0) / SIXTEENTHS_PER_LDU;
    return excuse.excuses(
      view[at + PAIR_OWNER] ?? 0,
      view[at + PAIR_HELD_INSTANCE] ?? 0,
      view[at + PAIR_PLACED_INSTANCE] ?? 0,
      region,
    );
  }

  private stageExemptions(exempt: BodyExemptions): void {
    const covers = exempt.zones.coverRects();
    const words = exempt.withheld.size + covers.length;
    if (this.exemptionWords.length < words) this.exemptionWords = new Uint32Array(words);
    let at = 0;
    for (const owner of exempt.withheld) this.exemptionWords[at++] = owner;
    this.exemptionWords.set(covers, at);
    this.kernel.volumesExemptions(
      this.exemptionWords,
      exempt.withheld.size,
      covers.length / ZONE_WORDS,
    );
  }

  private readOverlap(at: number, exempt: BodyExemptions, out: OverlapHit): void {
    const head = this.kernel.rows(VOLUME_HIT_WORDS + 1);
    const deferred = head[VOLUME_HIT_WORDS] ?? 0;
    const view = this.kernel.rows(VOLUME_HIT_WORDS + 1 + deferred * DEFERRED_WORDS);
    if (view[HIT_WROTE] === 1) {
      out.instance = view[HIT_INSTANCE] ?? 0;
      out.bottomLdu = (view[HIT_BOTTOM] ?? 0) / SIXTEENTHS_PER_LDU;
      out.topLdu = (view[HIT_TOP] ?? 0) / SIXTEENTHS_PER_LDU;
      out.candidateInstance = view[HIT_CANDIDATE] ?? 0;
      out.candidateBottomLdu = (view[HIT_CANDIDATE_BOTTOM] ?? 0) / SIXTEENTHS_PER_LDU;
      out.candidateTopLdu = (view[HIT_CANDIDATE_TOP] ?? 0) / SIXTEENTHS_PER_LDU;
    }
    if (at !== NO_OVERLAP) {
      out.owner = view[HIT_OWNER] ?? 0;
      out.cellX = view[HIT_CELL_X] ?? 0;
      out.cellZ = view[HIT_CELL_Z] ?? 0;
    }
    for (let d = 0; d < deferred; d++) {
      const base = VOLUME_HIT_WORDS + 1 + d * DEFERRED_WORDS;
      exempt.zones.defer(
        view[base] ?? 0,
        view[base + 1] ?? 0,
        view[base + 2] ?? 0,
        view[base + 3] ?? 0,
      );
    }
  }

  private keyOf(local: CellVolumes): number {
    let key = this.keys.get(local);
    if (key !== undefined) return key;
    key = this.nextKey++;
    this.load(local, key);
    this.keys.set(local, key);
    this.released.register(local, key);
    return key;
  }

  private load(local: CellVolumes, key: number): void {
    const parts = local.parts;
    const groups = parts.start.length - 1;
    const entries = parts.instance.length;
    const words = new Uint32Array(
      local.count * VOLUME_CELL_WORDS + groups + 1 + entries + entries * 4 + entries * 2,
    );
    let at = 0;
    for (let c = 0; c < local.count; c++) {
      words[at++] = local.cellX[c] ?? 0;
      words[at++] = local.cellZ[c] ?? 0;
      words[at++] = local.bottomLdu[c] ?? 0;
      words[at++] = local.topLdu[c] ?? 0;
      words[at++] = local.partsAt[c] ?? 0;
    }
    for (let g = 0; g <= groups; g++) words[at++] = parts.start[g] ?? 0;
    for (let e = 0; e < entries; e++) words[at++] = parts.instance[e] ?? 0;
    for (let e = 0; e < entries * 4; e++) words[at++] = parts.cellBox[e] ?? 0;
    for (let e = 0; e < entries * 2; e++) words[at++] = parts.heightBox[e] ?? 0;
    this.kernel.volumesLoad(this.world, key, words, {
      cells: local.count,
      groups,
      entries,
      turn: local.turn,
      sixteenthsUp: local.sixteenthsUp,
    });
  }
}
