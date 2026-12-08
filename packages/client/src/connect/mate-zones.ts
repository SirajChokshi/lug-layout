import {
  ENGAGED_AXIS,
  ENGAGED_FROM,
  ENGAGED_RADIUS,
  ENGAGED_TO,
  ENGAGED_U,
  ENGAGED_V,
  ENGAGEMENT_FLOATS,
  GENDER_MALE,
  NO_INSTANCE,
  NO_OVERLAP,
  NO_PARTNER,
  NO_TECHNIC_ITEM,
  NOT_ENGAGED,
  TECHNIC_WAIVER_INTS,
  firstOtherAxis,
  placeTechnicInto,
  PosedTechnicBuffer,
  secondOtherAxis,
  technicItemsOverlap,
  technicScratch,
  type LatticePose,
  type MateReport,
  type OverlapHit,
  type PairExcuse,
  type PosedTechnic,
  type TechnicSet,
} from "@brr/domain";
import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { HeldCells, IBodyIndex, ZoneCovers } from "./body-index.ts";
import { PART_BOX_FLOATS, posedBox, type PartBoxes } from "./part-boxes.ts";

export interface PlacedParts {
  readonly boxes: PartBoxes;
  readonly technic: TechnicSet;
  readonly pose: LatticePose;
}

const AXES = 3;
const X = 0;
const Y = 1;
const Z = 2;
const PARTNER = 0;
const OWN = 1;
const THEIRS = 2;
const CELL_X0 = 3;
const CELL_Z0 = 4;
const CELL_X1 = 5;
const CELL_Z1 = 6;
const WAIVED = 7;
const WAIVER = 8;
const ZONE_INTS = WAIVER + TECHNIC_WAIVER_INTS;
const DEFERRED_INTS = 4;
const NOT_A_RISING_JOINT = 0;
const HELD_SIDE_MALE = 1;
const PLACED_SIDE_MALE = 2;
const SPAN_FROM = 0;
const SPAN_TO = 1;
const PEG_X0 = 2;
const PEG_Z0 = 3;
const PEG_X1 = 4;
const PEG_Z1 = 5;
const JOINT_FLOATS = 6;
const INITIAL_ZONES = 16;
const NO_ZONE = -1;
const COVER_INTS = 5;
const NO_COVERS = new Int32Array(0);

function intersect(a: Float64Array, b: Float64Array, out: Float64Array): boolean {
  for (let k = 0; k < AXES; k++) {
    out[k] = Math.max(a[k] ?? 0, b[k] ?? 0);
    out[AXES + k] = Math.min(a[AXES + k] ?? 0, b[AXES + k] ?? 0);
    if ((out[k] ?? 0) >= (out[AXES + k] ?? 0)) return false;
  }
  return true;
}

function within(inner: Float64Array, outer: Float64Array, at: number): boolean {
  for (let k = 0; k < AXES; k++) {
    if ((inner[k] ?? 0) < (outer[at + k] ?? 0)) return false;
    if ((inner[AXES + k] ?? 0) > (outer[at + AXES + k] ?? 0)) return false;
  }
  return true;
}

export type OwnerOrder = (owner: number, than: number) => boolean;

function precedes(owner: number, than: number, ahead: OwnerOrder): boolean {
  return ahead(owner, than) || (!ahead(than, owner) && owner < than);
}

export function copyBlocker(owner: number, from: OverlapHit, to: OverlapHit): void {
  to.owner = owner;
  to.instance = from.instance;
  to.candidateInstance = from.candidateInstance;
  to.bottomLdu = from.bottomLdu;
  to.topLdu = from.topLdu;
  to.candidateBottomLdu = from.candidateBottomLdu;
  to.candidateTopLdu = from.candidateTopLdu;
}

export class MateZones implements PairExcuse, ZoneCovers {
  private coverWords = new Int32Array(0);
  private zones = 0;
  private zoneInts = new Int32Array(INITIAL_ZONES * ZONE_INTS);
  private zoneBoxes = new Float64Array(INITIAL_ZONES * PART_BOX_FLOATS);
  private deferred = 0;
  private deferredInts = new Int32Array(INITIAL_ZONES * DEFERRED_INTS);
  private waivers = new Int32Array(INITIAL_ZONES * TECHNIC_WAIVER_INTS);
  private zoneOfJoint = new Int32Array(INITIAL_ZONES);
  private risingSide = new Uint8Array(INITIAL_ZONES);
  private rising = new Float64Array(INITIAL_ZONES * JOINT_FLOATS);
  private readonly ownBox = new Float64Array(PART_BOX_FLOATS);
  private readonly theirBox = new Float64Array(PART_BOX_FLOATS);
  private readonly region = new Float64Array(PART_BOX_FLOATS);
  private readonly cylinder = new Float64Array(PART_BOX_FLOATS);
  private boxes: PartBoxes | null = null;
  private technic: TechnicSet | null = null;
  private pose: LatticePose | null = null;
  private placed: ReadonlyMap<number, PlacedParts> | null = null;
  private posedTechnic: PosedTechnic | null = null;
  private posedTechnicOf: TechnicSet | null = null;
  private readonly theirTechnic = new PosedTechnicBuffer();
  private readonly rival: OverlapHit = {
    owner: NO_PARTNER,
    instance: NO_INSTANCE,
    candidateInstance: NO_INSTANCE,
    bottomLdu: 0,
    topLdu: 0,
    cellX: 0,
    cellZ: 0,
    candidateBottomLdu: 0,
    candidateTopLdu: 0,
  };

  clear(): void {
    this.zones = 0;
    this.deferred = 0;
  }

  collect(
    report: MateReport,
    boxes: PartBoxes,
    technic: TechnicSet,
    pose: LatticePose,
    placed: ReadonlyMap<number, PlacedParts>,
  ): number {
    this.clear();
    this.boxes = boxes;
    this.technic = technic;
    this.pose = pose;
    this.placed = placed;
    this.reserveZones(report.count, report.jointCount);
    this.zoneOfJoint.fill(NO_ZONE, 0, report.jointCount);
    for (let k = 0; k < report.count; k++) {
      const partner = report.partner[k] ?? NO_PARTNER;
      const own = report.instance[k] ?? NO_INSTANCE;
      const theirs = report.partnerInstance[k] ?? NO_INSTANCE;
      const other = partner === NO_PARTNER ? undefined : placed.get(partner);
      if (!other || own === NO_INSTANCE || theirs === NO_INSTANCE) continue;
      posedBox(boxes.boxes, own, pose, this.ownBox);
      posedBox(other.boxes.boxes, theirs, other.pose, this.theirBox);
      if (!intersect(this.ownBox, this.theirBox, this.region)) continue;
      const engaged = report.engagement[k * ENGAGEMENT_FLOATS + ENGAGED_AXIS] ?? NOT_ENGAGED;
      if (engaged !== NOT_ENGAGED && !this.cutToEngagement(report, k)) continue;
      const joint = report.joint[k] ?? 0;
      const zone = this.zoneOfJoint[joint] ?? NO_ZONE;
      if (zone === NO_ZONE) {
        this.zoneOfJoint[joint] = this.addZone(
          partner,
          own,
          theirs,
          engaged !== NOT_ENGAGED,
          report,
          k,
        );
      } else {
        this.widenZone(zone, report, k);
      }
    }
    this.reserveDeferred(this.zoneCells());
    if (this.zones > 0 && technic.count > 0) placeTechnicInto(technic, pose, this.posed(technic));
    return this.zones;
  }

  covers(owner: number, cellX: number, cellZ: number): boolean {
    for (let z = 0; z < this.zones; z++) {
      const at = z * ZONE_INTS;
      if (
        this.zoneInts[at + PARTNER] === owner &&
        cellX >= (this.zoneInts[at + CELL_X0] ?? 0) &&
        cellX < (this.zoneInts[at + CELL_X1] ?? 0) &&
        cellZ >= (this.zoneInts[at + CELL_Z0] ?? 0) &&
        cellZ < (this.zoneInts[at + CELL_Z1] ?? 0)
      ) {
        return true;
      }
    }
    return false;
  }

  exempts(owner: number, cellX: number, cellZ: number, heldCell: number): boolean {
    if (!this.covers(owner, cellX, cellZ)) return false;
    this.defer(owner, cellX, cellZ, heldCell);
    return true;
  }

  coverRects(): Int32Array {
    if (this.zones === 0) return NO_COVERS;
    const words = this.zones * COVER_INTS;
    if (this.coverWords.length < words) this.coverWords = new Int32Array(words);
    for (let z = 0; z < this.zones; z++) {
      const at = z * ZONE_INTS;
      const to = z * COVER_INTS;
      this.coverWords[to] = this.zoneInts[at + PARTNER] ?? 0;
      this.coverWords[to + 1] = this.zoneInts[at + CELL_X0] ?? 0;
      this.coverWords[to + 2] = this.zoneInts[at + CELL_Z0] ?? 0;
      this.coverWords[to + 3] = this.zoneInts[at + CELL_X1] ?? 0;
      this.coverWords[to + 4] = this.zoneInts[at + CELL_Z1] ?? 0;
    }
    return this.coverWords.subarray(0, words);
  }

  firstOverlap(index: IBodyIndex, held: HeldCells, out: OverlapHit): number {
    const placed = this.placed;
    if (!placed) return NO_OVERLAP;
    for (let d = 0; d < this.deferred; d++) {
      const at = d * DEFERRED_INTS;
      const owner = this.deferredInts[at] ?? 0;
      const cellX = this.deferredInts[at + 1] ?? 0;
      const cellZ = this.deferredInts[at + 2] ?? 0;
      const heldCell = this.deferredInts[at + 3] ?? 0;
      if (!placed.has(owner)) throw new RangeError(`placement ${owner} has volume but no parts`);
      if (!index.firstUnexcusedOverlap(held, cellX, cellZ, heldCell, owner, this, out)) continue;
      out.cellX = cellX;
      out.cellZ = cellZ;
      return heldCell;
    }
    return NO_OVERLAP;
  }

  leastOverlapAt(
    index: IBodyIndex,
    held: HeldCells,
    heldCell: number,
    ahead: OwnerOrder,
    out: OverlapHit,
  ): void {
    let tested = NO_PARTNER;
    for (;;) {
      const owner = this.nextDeferredAhead(heldCell, out.owner, tested, ahead);
      if (owner === NO_PARTNER) return;
      if (
        index.firstUnexcusedOverlap(held, out.cellX, out.cellZ, heldCell, owner, this, this.rival)
      ) {
        copyBlocker(owner, this.rival, out);
        return;
      }
      tested = owner;
    }
  }

  excuses(owner: number, own: number, theirs: number, region: Float64Array): boolean {
    const other = this.placed?.get(owner);
    if (!other) return false;
    this.region.set(region);
    return this.excused(owner, own, theirs, other);
  }

  private cutToEngagement(report: MateReport, k: number): boolean {
    const at = k * ENGAGEMENT_FLOATS;
    const along = report.engagement[at + ENGAGED_AXIS] ?? 0;
    const u = firstOtherAxis(along);
    const v = secondOtherAxis(along);
    const atU = (report.engagement[at + ENGAGED_U] ?? 0) / SIXTEENTHS_PER_LDU;
    const atV = (report.engagement[at + ENGAGED_V] ?? 0) / SIXTEENTHS_PER_LDU;
    const radius = (report.engagement[at + ENGAGED_RADIUS] ?? 0) / SIXTEENTHS_PER_LDU;
    this.cylinder[along] = (report.engagement[at + ENGAGED_FROM] ?? 0) / SIXTEENTHS_PER_LDU;
    this.cylinder[AXES + along] = (report.engagement[at + ENGAGED_TO] ?? 0) / SIXTEENTHS_PER_LDU;
    this.cylinder[u] = atU - radius;
    this.cylinder[AXES + u] = atU + radius;
    this.cylinder[v] = atV - radius;
    this.cylinder[AXES + v] = atV + radius;
    if (along === Y) {
      this.toCellEdges(u);
      this.toCellEdges(v);
    }
    return intersect(this.region, this.cylinder, this.region);
  }

  private toCellEdges(across: number): void {
    this.cylinder[across] = Math.floor((this.cylinder[across] ?? 0) / STUD_LDU) * STUD_LDU;
    this.cylinder[AXES + across] =
      Math.ceil((this.cylinder[AXES + across] ?? 0) / STUD_LDU) * STUD_LDU;
  }

  private addZone(
    partner: number,
    own: number,
    theirs: number,
    engaged: boolean,
    report: MateReport,
    k: number,
  ): number {
    const z = this.zones++;
    const at = z * ZONE_INTS;
    const e = k * ENGAGEMENT_FLOATS;
    const lineU = report.engagement[e + ENGAGED_U] ?? 0;
    const lineV = report.engagement[e + ENGAGED_V] ?? 0;
    const onWholeLine = lineU % SIXTEENTHS_PER_LDU === 0 && lineV % SIXTEENTHS_PER_LDU === 0;
    const waived = engaged && onWholeLine;
    this.zoneInts[at + PARTNER] = partner;
    this.zoneInts[at + OWN] = own;
    this.zoneInts[at + THEIRS] = theirs;
    this.zoneInts[at + WAIVED] = waived ? 1 : 0;
    this.zoneInts[at + WAIVER] = waived ? (report.engagement[e + ENGAGED_AXIS] ?? 0) : 0;
    this.zoneInts[at + WAIVER + 1] = waived ? lineU / SIXTEENTHS_PER_LDU : 0;
    this.zoneInts[at + WAIVER + 2] = waived ? lineV / SIXTEENTHS_PER_LDU : 0;
    this.zoneInts[at + WAIVER + 3] = waived
      ? Math.floor((report.engagement[e + ENGAGED_FROM] ?? 0) / SIXTEENTHS_PER_LDU)
      : 0;
    this.zoneInts[at + WAIVER + 4] = waived
      ? Math.ceil((report.engagement[e + ENGAGED_TO] ?? 0) / SIXTEENTHS_PER_LDU)
      : 0;
    this.zoneBoxes.set(this.region, z * PART_BOX_FLOATS);
    this.noteRisingJoint(z, engaged, report, k);
    this.coverCells(z);
    return z;
  }

  private noteRisingJoint(z: number, engaged: boolean, report: MateReport, k: number): void {
    const e = k * ENGAGEMENT_FLOATS;
    if (!engaged || report.engagement[e + ENGAGED_AXIS] !== Y) {
      this.risingSide[z] = NOT_A_RISING_JOINT;
      return;
    }
    this.risingSide[z] = report.gender[k] === GENDER_MALE ? HELD_SIDE_MALE : PLACED_SIDE_MALE;
    const radius = (report.engagement[e + ENGAGED_RADIUS] ?? 0) / SIXTEENTHS_PER_LDU;
    const atX = (report.engagement[e + ENGAGED_U] ?? 0) / SIXTEENTHS_PER_LDU;
    const atZ = (report.engagement[e + ENGAGED_V] ?? 0) / SIXTEENTHS_PER_LDU;
    const at = z * JOINT_FLOATS;
    this.rising[at + SPAN_FROM] = (report.engagement[e + ENGAGED_FROM] ?? 0) / SIXTEENTHS_PER_LDU;
    this.rising[at + SPAN_TO] = (report.engagement[e + ENGAGED_TO] ?? 0) / SIXTEENTHS_PER_LDU;
    this.rising[at + PEG_X0] = atX - radius;
    this.rising[at + PEG_Z0] = atZ - radius;
    this.rising[at + PEG_X1] = atX + radius;
    this.rising[at + PEG_Z1] = atZ + radius;
  }

  private besideRisingPeg(owner: number, own: number, theirs: number): boolean {
    const region = this.region;
    for (let z = 0; z < this.zones; z++) {
      const at = z * ZONE_INTS;
      if (this.zoneInts[at + PARTNER] !== owner) continue;
      const side = this.risingSide[z];
      const male =
        (side === PLACED_SIDE_MALE && this.zoneInts[at + THEIRS] === theirs) ||
        (side === HELD_SIDE_MALE && this.zoneInts[at + OWN] === own);
      if (!male) continue;
      const j = z * JOINT_FLOATS;
      const withinSpan =
        (region[Y] ?? 0) >= (this.rising[j + SPAN_FROM] ?? 0) &&
        (region[AXES + Y] ?? 0) <= (this.rising[j + SPAN_TO] ?? 0);
      const clearOfPeg =
        (region[AXES + X] ?? 0) <= (this.rising[j + PEG_X0] ?? 0) ||
        (region[X] ?? 0) >= (this.rising[j + PEG_X1] ?? 0) ||
        (region[AXES + Z] ?? 0) <= (this.rising[j + PEG_Z0] ?? 0) ||
        (region[Z] ?? 0) >= (this.rising[j + PEG_Z1] ?? 0);
      if (withinSpan && clearOfPeg) return true;
    }
    return false;
  }

  private widenZone(z: number, report: MateReport, k: number): void {
    const at = z * PART_BOX_FLOATS;
    for (let a = 0; a < AXES; a++) {
      this.zoneBoxes[at + a] = Math.min(this.zoneBoxes[at + a] ?? 0, this.region[a] ?? 0);
      this.zoneBoxes[at + AXES + a] = Math.max(
        this.zoneBoxes[at + AXES + a] ?? 0,
        this.region[AXES + a] ?? 0,
      );
    }
    this.coverCells(z);
    const zi = z * ZONE_INTS;
    if (this.zoneInts[zi + WAIVED] !== 1) return;
    const e = k * ENGAGEMENT_FLOATS;
    this.zoneInts[zi + WAIVER + 3] = Math.min(
      this.zoneInts[zi + WAIVER + 3] ?? 0,
      Math.floor((report.engagement[e + ENGAGED_FROM] ?? 0) / SIXTEENTHS_PER_LDU),
    );
    this.zoneInts[zi + WAIVER + 4] = Math.max(
      this.zoneInts[zi + WAIVER + 4] ?? 0,
      Math.ceil((report.engagement[e + ENGAGED_TO] ?? 0) / SIXTEENTHS_PER_LDU),
    );
  }

  private coverCells(z: number): void {
    const box = z * PART_BOX_FLOATS;
    const at = z * ZONE_INTS;
    this.zoneInts[at + CELL_X0] = Math.floor((this.zoneBoxes[box + X] ?? 0) / STUD_LDU);
    this.zoneInts[at + CELL_Z0] = Math.floor((this.zoneBoxes[box + Z] ?? 0) / STUD_LDU);
    this.zoneInts[at + CELL_X1] = Math.ceil((this.zoneBoxes[box + AXES + X] ?? 0) / STUD_LDU);
    this.zoneInts[at + CELL_Z1] = Math.ceil((this.zoneBoxes[box + AXES + Z] ?? 0) / STUD_LDU);
  }

  private zoneCells(): number {
    let cells = 0;
    for (let z = 0; z < this.zones; z++) {
      const at = z * ZONE_INTS;
      cells +=
        ((this.zoneInts[at + CELL_X1] ?? 0) - (this.zoneInts[at + CELL_X0] ?? 0)) *
        ((this.zoneInts[at + CELL_Z1] ?? 0) - (this.zoneInts[at + CELL_Z0] ?? 0));
    }
    return cells;
  }

  private excused(owner: number, own: number, theirs: number, other: PlacedParts): boolean {
    let mated = false;
    let contained = false;
    let waivers = 0;
    for (let z = 0; z < this.zones; z++) {
      const at = z * ZONE_INTS;
      if (
        this.zoneInts[at + PARTNER] !== owner ||
        this.zoneInts[at + OWN] !== own ||
        this.zoneInts[at + THEIRS] !== theirs
      ) {
        continue;
      }
      mated = true;
      contained ||= within(this.region, this.zoneBoxes, z * PART_BOX_FLOATS);
      if (this.zoneInts[at + WAIVED] !== 1) continue;
      for (let w = 0; w < TECHNIC_WAIVER_INTS; w++) {
        this.waivers[waivers * TECHNIC_WAIVER_INTS + w] = this.zoneInts[at + WAIVER + w] ?? 0;
      }
      waivers++;
    }
    if (!mated) return this.besideRisingPeg(owner, own, theirs);
    const ownItem = this.technic?.itemOfInstance[own] ?? NO_TECHNIC_ITEM;
    const theirItem = other.technic.itemOfInstance[theirs] ?? NO_TECHNIC_ITEM;
    const posed = this.posedTechnic;
    if (ownItem === NO_TECHNIC_ITEM || theirItem === NO_TECHNIC_ITEM || !posed) return contained;
    const theirPosed = this.theirTechnic.placeItem(other.technic, theirItem, other.pose);
    return !technicItemsOverlap(posed, ownItem, theirPosed, theirItem, this.waivers, waivers);
  }

  private nextDeferredAhead(
    heldCell: number,
    leader: number,
    tested: number,
    ahead: OwnerOrder,
  ): number {
    let next = NO_PARTNER;
    for (let d = 0; d < this.deferred; d++) {
      const at = d * DEFERRED_INTS;
      if (this.deferredInts[at + 3] !== heldCell) continue;
      const owner = this.deferredInts[at] ?? NO_PARTNER;
      if (!ahead(owner, leader)) continue;
      if (tested !== NO_PARTNER && !precedes(tested, owner, ahead)) continue;
      if (next === NO_PARTNER || precedes(owner, next, ahead)) next = owner;
    }
    return next;
  }

  defer(owner: number, cellX: number, cellZ: number, heldCell: number): void {
    for (let d = 0; d < this.deferred; d++) {
      const at = d * DEFERRED_INTS;
      if (
        this.deferredInts[at] === owner &&
        this.deferredInts[at + 1] === cellX &&
        this.deferredInts[at + 2] === cellZ
      ) {
        return;
      }
    }
    const at = this.deferred++ * DEFERRED_INTS;
    this.deferredInts[at] = owner;
    this.deferredInts[at + 1] = cellX;
    this.deferredInts[at + 2] = cellZ;
    this.deferredInts[at + 3] = heldCell;
  }

  private reserveZones(zones: number, joints: number): void {
    if (joints > this.zoneOfJoint.length) this.zoneOfJoint = new Int32Array(joints);
    if (zones * ZONE_INTS <= this.zoneInts.length) return;
    this.zoneInts = new Int32Array(zones * ZONE_INTS);
    this.zoneBoxes = new Float64Array(zones * PART_BOX_FLOATS);
    this.risingSide = new Uint8Array(zones);
    this.rising = new Float64Array(zones * JOINT_FLOATS);
    this.waivers = new Int32Array(zones * TECHNIC_WAIVER_INTS);
  }

  private reserveDeferred(cells: number): void {
    if (cells * DEFERRED_INTS <= this.deferredInts.length) return;
    this.deferredInts = new Int32Array(cells * DEFERRED_INTS);
  }

  private posed(local: TechnicSet): PosedTechnic {
    if (!this.posedTechnic || this.posedTechnicOf !== local) {
      this.posedTechnic = technicScratch(local);
      this.posedTechnicOf = local;
    }
    return this.posedTechnic;
  }
}
