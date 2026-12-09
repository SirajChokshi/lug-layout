import {
  ENGAGED_AXIS,
  ENGAGED_FROM,
  ENGAGED_RADIUS,
  ENGAGED_TO,
  ENGAGED_U,
  ENGAGED_V,
  ENGAGEMENT_FLOATS,
  MateClasses,
  NO_OVERLAP,
  VOLUME_CELL_WORDS,
  VOLUME_HIT_WORDS,
  VOLUME_ROW_FLOATS,
  VOLUME_ROW_WORDS,
  type CellVolumes,
  type LatticePose,
  type LayoutKernel,
  type MateReport,
  type ModelConnectors,
  type NearFootprints,
  type OverlapHit,
  type OwnerFilter,
  type OwnerSkip,
  type PartOverlaps,
  type PlacedPartVisitor,
  type SnapMating,
  type TechnicSet,
} from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { HeldCells, IBodyIndex, SearchBody, TableCellCovered } from "../connect/body-index.ts";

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
const NO_MOVING = -1;
const BOX_INTS = 6;
const FEATURE_WORDS = 6;
const CONNECTOR_WORDS = 6;
const BODY_HEADER_WORDS = 8;
const COORDINATES = 3;

function movingOrNull(moving: number): number | null {
  return moving === NO_MOVING ? null : moving;
}

function readHit(view: Int32Array, out: OverlapHit): void {
  out.owner = view[HIT_OWNER] ?? 0;
  out.instance = view[HIT_INSTANCE] ?? 0;
  out.bottomLdu = (view[HIT_BOTTOM] ?? 0) / SIXTEENTHS_PER_LDU;
  out.topLdu = (view[HIT_TOP] ?? 0) / SIXTEENTHS_PER_LDU;
  out.cellX = view[HIT_CELL_X] ?? 0;
  out.cellZ = view[HIT_CELL_Z] ?? 0;
  out.candidateInstance = view[HIT_CANDIDATE] ?? 0;
  out.candidateBottomLdu = (view[HIT_CANDIDATE_BOTTOM] ?? 0) / SIXTEENTHS_PER_LDU;
  out.candidateTopLdu = (view[HIT_CANDIDATE_TOP] ?? 0) / SIXTEENTHS_PER_LDU;
}

function technicWords(technic: TechnicSet): number {
  const items = technic.count;
  const features = technic.axis.length;
  return (
    technic.itemOfInstance.length +
    items +
    items * BOX_INTS +
    items +
    1 +
    features * FEATURE_WORDS +
    technic.radii.length
  );
}

export class KernelBodyIndex implements IBodyIndex {
  private readonly world: number;
  private readonly volumeKeys = new WeakMap<CellVolumes, number>();
  private readonly bodyKeys = new WeakMap<SearchBody, number>();
  private readonly releasedVolumes: FinalizationRegistry<number>;
  private readonly releasedBodies: FinalizationRegistry<number>;
  private readonly items = new Map<string, number>();
  private readonly classes: MateClasses;
  private stagedClasses = 0;
  private nextKey = 1;
  private zoned = false;
  private hintWords = new Uint32Array(0);
  private withheldWords = new Uint32Array(0);
  private withheldCount = 0;
  private readonly stageWithheld = (placement: number): void => {
    this.withheldWords[this.withheldCount++] = placement;
  };
  private rowWords = new Uint32Array(0);
  private rowFloats = new Float64Array(0);
  private readonly hitWords = new Int32Array(VOLUME_HIT_WORDS);

  constructor(
    private readonly kernel: LayoutKernel,
    mating: SnapMating,
  ) {
    this.world = kernel.volumesNew();
    this.classes = new MateClasses(mating);
    this.releasedVolumes = new FinalizationRegistry((key) => kernel.volumesUnload(this.world, key));
    this.releasedBodies = new FinalizationRegistry((key) =>
      kernel.volumesBodyUnload(this.world, key),
    );
  }

  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void {
    this.kernel.volumesAdd(this.world, placement, this.bodyKeyOf(body), pose, this.itemOf(item));
  }

  remove(placement: number): void {
    this.kernel.volumesRemove(this.world, placement);
  }

  clear(): void {
    this.kernel.volumesClear(this.world);
  }

  withhold(placements: ReadonlySet<number>): void {
    if (this.withheldWords.length < placements.size) {
      this.withheldWords = new Uint32Array(placements.size);
    }
    this.withheldCount = 0;
    placements.forEach(this.stageWithheld);
    this.kernel.volumesWithhold(this.world, this.withheldWords, this.withheldCount);
  }

  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    moving: number,
    out: OverlapHit,
  ): number {
    if (this.hintWords.length !== hints.length) this.hintWords = new Uint32Array(hints.length);
    for (let h = 0; h < hints.length; h++) this.hintWords[h] = hints[h] ?? NO_OVERLAP;
    const at = this.kernel.volumesFirstOverlap(
      this.world,
      this.volumesKeyOf(held.local),
      held.pose,
      movingOrNull(moving),
      this.hintWords,
    );
    const view = this.kernel.rows(VOLUME_HIT_WORDS + 1);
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
    return at;
  }

  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): boolean {
    const found = this.kernel.volumesOverlapAt(
      this.world,
      this.volumesKeyOf(held.local),
      held.pose,
      cellX,
      cellZ,
      heldCell,
      movingOrNull(moving),
    );
    if (!found) return false;
    const view = this.kernel.rows(VOLUME_HIT_WORDS);
    const x = out.cellX;
    const z = out.cellZ;
    readHit(view, out);
    out.cellX = x;
    out.cellZ = z;
    return true;
  }

  collectZones(report: MateReport, body: SearchBody, pose: LatticePose): number {
    const rows = report.count;
    if (this.rowWords.length < rows * VOLUME_ROW_WORDS) {
      this.rowWords = new Uint32Array(rows * VOLUME_ROW_WORDS);
      this.rowFloats = new Float64Array(rows * VOLUME_ROW_FLOATS);
    }
    const engagement = report.engagement;
    for (let k = 0; k < rows; k++) {
      const w = k * VOLUME_ROW_WORDS;
      const f = k * VOLUME_ROW_FLOATS;
      const e = k * ENGAGEMENT_FLOATS;
      this.rowWords[w] = report.partner[k] ?? 0;
      this.rowWords[w + 1] = report.instance[k] ?? 0;
      this.rowWords[w + 2] = report.partnerInstance[k] ?? 0;
      this.rowWords[w + 3] = report.joint[k] ?? 0;
      this.rowWords[w + 4] = report.gender[k] ?? 0;
      this.rowWords[w + 5] = engagement[e + ENGAGED_AXIS] ?? 0;
      this.rowFloats[f] = engagement[e + ENGAGED_U] ?? 0;
      this.rowFloats[f + 1] = engagement[e + ENGAGED_V] ?? 0;
      this.rowFloats[f + 2] = engagement[e + ENGAGED_FROM] ?? 0;
      this.rowFloats[f + 3] = engagement[e + ENGAGED_TO] ?? 0;
      this.rowFloats[f + 4] = engagement[e + ENGAGED_RADIUS] ?? 0;
    }
    const zones = this.kernel.volumesZones(
      this.world,
      this.bodyKeyOf(body),
      pose,
      this.rowWords,
      this.rowFloats,
      rows,
      report.jointCount,
    );
    this.zoned = zones > 0;
    return zones;
  }

  clearZones(): void {
    this.zoned = false;
  }

  firstZonedOverlap(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): number {
    const cell = this.kernel.volumesBlocking(
      this.world,
      this.bodyKeyOf(body),
      pose,
      movingOrNull(moving),
    );
    if (cell !== NO_OVERLAP) readHit(this.kernel.rows(VOLUME_HIT_WORDS), out);
    return cell;
  }

  nameBlocker(
    body: SearchBody,
    pose: LatticePose,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): void {
    const hit = this.hitWords;
    hit[HIT_OWNER] = out.owner;
    hit[HIT_INSTANCE] = out.instance;
    hit[HIT_BOTTOM] = out.bottomLdu * SIXTEENTHS_PER_LDU;
    hit[HIT_TOP] = out.topLdu * SIXTEENTHS_PER_LDU;
    hit[HIT_CELL_X] = out.cellX;
    hit[HIT_CELL_Z] = out.cellZ;
    hit[HIT_CANDIDATE] = out.candidateInstance;
    hit[HIT_CANDIDATE_BOTTOM] = out.candidateBottomLdu * SIXTEENTHS_PER_LDU;
    hit[HIT_CANDIDATE_TOP] = out.candidateTopLdu * SIXTEENTHS_PER_LDU;
    this.kernel.volumesNameBlocker(
      this.world,
      this.bodyKeyOf(body),
      pose,
      heldCell,
      this.zoned,
      movingOrNull(moving),
      hit,
    );
    readHit(this.kernel.rows(VOLUME_HIT_WORDS), out);
  }

  pushesIn(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): boolean {
    const pushed = this.kernel.volumesPushesIn(
      this.world,
      this.bodyKeyOf(body),
      pose,
      movingOrNull(moving),
    );
    if (pushed) readHit(this.kernel.rows(VOLUME_HIT_WORDS), out);
    return pushed;
  }

  restingOn(held: HeldCells, moving: number): number[] {
    const owners: number[] = [];
    this.restingOnInto(held, moving, owners);
    return owners;
  }

  restingOnInto(held: HeldCells, moving: number, out: number[]): number {
    const count = this.kernel.volumesRestingOn(
      this.world,
      this.volumesKeyOf(held.local),
      held.pose,
      movingOrNull(moving),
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
    const key = this.volumesKeyOf(held.local);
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
      this.volumesKeyOf(held.local),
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

  private itemOf(item: string): number {
    let id = this.items.get(item);
    if (id !== undefined) return id;
    id = this.items.size;
    this.kernel.volumesItem(this.world, id, item);
    this.items.set(item, id);
    return id;
  }

  private volumesKeyOf(local: CellVolumes): number {
    let key = this.volumeKeys.get(local);
    if (key !== undefined) return key;
    key = this.nextKey++;
    this.loadVolumes(local, key);
    this.volumeKeys.set(local, key);
    this.releasedVolumes.register(local, key);
    return key;
  }

  private bodyKeyOf(body: SearchBody): number {
    let key = this.bodyKeys.get(body);
    if (key !== undefined) return key;
    const volumes = this.volumesKeyOf(body.volumes);
    key = this.nextKey++;
    const words = this.bodyWords(body);
    this.kernel.volumesBody(this.world, key, volumes, words, words.length);
    this.bodyKeys.set(body, key);
    this.releasedBodies.register(body, key);
    return key;
  }

  private connectorClasses(model: ModelConnectors): Int32Array {
    const classes = this.classes.classesOf(model);
    if (this.classes.count > this.stagedClasses) {
      this.kernel.volumesClasses(this.world, this.classes);
      this.stagedClasses = this.classes.count;
    }
    return classes;
  }

  private bodyWords(body: SearchBody): Uint32Array {
    const { boxes, technic, studs } = body;
    const model = studs.model;
    const classes = this.connectorClasses(model);
    const instances = boxes.boxes.length / BOX_INTS;
    const lines = studs.lineConnector.length;
    const words = new Uint32Array(
      BODY_HEADER_WORDS +
        boxes.boxes.length +
        technicWords(technic) +
        studs.count * (2 + BOX_INTS) +
        studs.count +
        1 +
        lines +
        model.count * CONNECTOR_WORDS,
    );
    let at = 0;
    for (const count of [
      instances,
      technic.count,
      technic.axis.length,
      technic.radii.length,
      technic.itemOfInstance.length,
      studs.count,
      lines,
      model.count,
    ]) {
      words[at++] = count;
    }
    words.set(boxes.boxes, at);
    at += boxes.boxes.length;
    at = this.writeTechnic(technic, words, at);
    for (let s = 0; s < studs.count; s++) words[at++] = studs.instance[s] ?? 0;
    words.set(studs.solid.subarray(0, studs.count * BOX_INTS), at);
    at += studs.count * BOX_INTS;
    for (let s = 0; s < studs.count; s++) words[at++] = studs.axis[s] ?? 0;
    words.set(studs.lineStart.subarray(0, studs.count + 1), at);
    at += studs.count + 1;
    words.set(studs.lineConnector, at);
    at += lines;
    for (let c = 0; c < model.count; c++) {
      words[at++] = model.origin[c * COORDINATES] ?? 0;
      words[at++] = model.origin[c * COORDINATES + 1] ?? 0;
      words[at++] = model.origin[c * COORDINATES + 2] ?? 0;
      words[at++] = model.axis[c] ?? 0;
      words[at++] = model.gender[c] ?? 0;
      words[at++] = classes[c] ?? 0;
    }
    return words;
  }

  private writeTechnic(technic: TechnicSet, words: Uint32Array, from: number): number {
    let at = from;
    for (let i = 0; i < technic.itemOfInstance.length; i++) {
      words[at++] = technic.itemOfInstance[i] ?? 0;
    }
    for (let item = 0; item < technic.count; item++) words[at++] = technic.kind[item] ?? 0;
    for (let k = 0; k < technic.count * BOX_INTS; k++) {
      words[at++] = (technic.box[k] ?? 0) * SIXTEENTHS_PER_LDU;
    }
    for (let item = 0; item <= technic.count; item++) words[at++] = technic.featureStart[item] ?? 0;
    for (let f = 0; f < technic.axis.length; f++) {
      words[at++] = technic.axis[f] ?? 0;
      words[at++] = technic.atU[f] ?? 0;
      words[at++] = technic.atV[f] ?? 0;
      words[at++] = technic.from[f] ?? 0;
      words[at++] = technic.bins[f] ?? 0;
      words[at++] = technic.radiusStart[f] ?? 0;
    }
    for (let r = 0; r < technic.radii.length; r++) words[at++] = technic.radii[r] ?? 0;
    return at;
  }

  private loadVolumes(local: CellVolumes, key: number): void {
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
