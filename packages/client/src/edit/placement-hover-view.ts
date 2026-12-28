import {
  GENDER_MALE,
  NO_INSTANCE,
  NO_PARTNER,
  NO_SHAPE,
  SECTION_AXLE,
  SECTION_FEMALE_FINGER,
  SECTION_FLARE_JOINS_NEXT,
  SECTION_FLARE_JOINS_PREVIOUS,
  SECTION_MALE_FINGER,
  SECTION_ROUND,
  SECTION_SQUARE,
  SOURCE_INFERRED,
  type LatticePose,
  type MateReport,
  type ModelConnectors,
  type SnapShapes,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import {
  CORE_REASON,
  PART_SUBJECT,
  PLACEMENT_SUBJECT,
  reasonFor,
  type Place,
  type Reason,
  type Subject,
} from "@brr/schema/outcome";
import { REASON, REMEDY, SUBJECT } from "../outcomes/outcome-codes.ts";
import type {
  ConnectorKindView,
  ConnectorSectionView,
  HoverMateCount,
  HoverRefusalHit,
  PlacedModelView,
  PlacementHover,
  SectionProfile,
} from "./placement-hover.ts";
import { RESTS_ON_TABLE_Y_PLATES } from "./cursor-pick.ts";
import { countsSeats } from "./placement-feedback.ts";

const HALF_STUD_LDU = STUD_LDU / 2;

function sectionProfile(code: number): SectionProfile {
  switch (code) {
    case SECTION_ROUND:
      return "round";
    case SECTION_AXLE:
      return "axle";
    case SECTION_SQUARE:
      return "square";
    case SECTION_FLARE_JOINS_PREVIOUS:
    case SECTION_FLARE_JOINS_NEXT:
      return "flare";
    case SECTION_MALE_FINGER:
    case SECTION_FEMALE_FINGER:
      return "finger";
    case COMPILER_WIRE.section.sphere:
      return "sphere";
    case COMPILER_WIRE.section.box:
      return "box";
    default:
      throw new RangeError(`snap section code ${code} has no profile`);
  }
}

export function connectorKind(
  shapes: SnapShapes,
  shape: number,
  gender: number,
  studShapes: Pick<ReadonlySet<number>, "has">,
): ConnectorKindView {
  const male = gender === GENDER_MALE;
  const first = shapes.firstSection(shape);
  const sections: ConnectorSectionView[] = [];
  for (let s = first; s < first + shapes.sectionCount(shape); s++) {
    const profile = sectionProfile(shapes.internedCode(s));
    sections.push({
      profile,
      sizeLdu: profile === "box" ? 0 : shapes.internedSize(s),
      lengthLdu: shapes.span(s),
    });
  }
  return {
    gender: male ? "male" : "female",
    slides: shapes.slides(shape),
    stud: male && studShapes.has(shape),
    sections,
  };
}

interface MateTally {
  readonly kind: ConnectorKindView;
  readonly partnerKinds: Map<number, ConnectorKindView>;
  connectors: number;
  joints: ReadonlySet<number>;
  readonly partners: Map<number, PlacedModelView>;
  inferred: number;
}

type PlacedView = (owner: number) => PlacedModelView | null;

const INITIAL_ROWS = 64;
const UNLABELLED = -1;
const INSERTION_RUN = 16;
const DIGIT_BITS = 8;
const DIGITS = 1 << DIGIT_BITS;
const DIGIT_MASK = DIGITS - 1;
const KEY_BITS = 32;

class CanonicalRows {
  order = new Int32Array(INITIAL_ROWS);
  label = new Int32Array(INITIAL_ROWS);
  labelled = 0;
  views: Array<PlacedModelView | null> = Array.from({ length: INITIAL_ROWS }, () => null);
  private merged = new Int32Array(INITIAL_ROWS);
  private family = new Int32Array(INITIAL_ROWS);
  private connector = new Int32Array(INITIAL_ROWS);
  private readonly counts = new Int32Array(DIGITS);
  private viewOwners = new Int32Array(INITIAL_ROWS);
  private ownerViews: Array<PlacedModelView | null> = Array.from(
    { length: INITIAL_ROWS },
    () => null,
  );
  private owners = 0;

  sort(report: MateReport, shapes: SnapShapes, placedView: PlacedView): void {
    const n = report.count;
    if (this.order.length < n) {
      this.order = new Int32Array(Math.max(n, this.order.length * 2));
      this.merged = new Int32Array(this.order.length);
      this.family = new Int32Array(this.order.length);
      this.connector = new Int32Array(this.order.length);
      this.views = Array.from({ length: this.order.length }, () => null);
    }
    const { family, connector, partner, shape } = report;
    this.owners = 0;
    let lowest = 0;
    let highest = 0;
    for (let k = 0; k < n; k++) {
      const own = connector[k] ?? 0;
      lowest = k === 0 ? own : Math.min(lowest, own);
      highest = k === 0 ? own : Math.max(highest, own);
      this.order[k] = k;
      this.family[k] = family[k] ?? 0;
      const owner = partner[k] ?? NO_PARTNER;
      const shaped = (shape[k] ?? NO_SHAPE) !== NO_SHAPE;
      this.views[k] = shaped && owner !== NO_PARTNER ? this.viewOf(owner, placedView) : null;
    }
    this.ownerViews.fill(null, 0, this.owners);
    for (let k = 0; k < n; k++) this.connector[k] = (connector[k] ?? 0) - lowest;
    const spread = highest - lowest;
    for (
      let shift = 0;
      shift < KEY_BITS && Math.floor(spread / 2 ** shift) > 0;
      shift += DIGIT_BITS
    ) {
      this.distribute(this.connector, shift, n);
    }
    this.distribute(this.family, 0, n);
    this.orderTies(report, shapes, n);
    this.relabel(report);
  }

  private viewOf(owner: number, placedView: PlacedView): PlacedModelView | null {
    for (let o = 0; o < this.owners; o++) {
      if (this.viewOwners[o] === owner) return this.ownerViews[o] ?? null;
    }
    if (this.owners === this.viewOwners.length) {
      const grown = new Int32Array(this.owners * 2);
      grown.set(this.viewOwners);
      this.viewOwners = grown;
      this.ownerViews.length = grown.length;
      this.ownerViews.fill(null, this.owners);
    }
    const view = placedView(owner);
    this.viewOwners[this.owners] = owner;
    this.ownerViews[this.owners] = view;
    this.owners++;
    return view;
  }

  private distribute(keys: Int32Array, shift: number, n: number): void {
    const counts = this.counts;
    const from = this.order;
    const into = this.merged;
    counts.fill(0);
    for (let i = 0; i < n; i++) {
      const digit = ((keys[from[i] ?? 0] ?? 0) >>> shift) & DIGIT_MASK;
      counts[digit] = (counts[digit] ?? 0) + 1;
    }
    let start = 0;
    for (let digit = 0; digit < DIGITS; digit++) {
      const count = counts[digit] ?? 0;
      counts[digit] = start;
      start += count;
    }
    for (let i = 0; i < n; i++) {
      const row = from[i] ?? 0;
      const digit = ((keys[row] ?? 0) >>> shift) & DIGIT_MASK;
      const at = counts[digit] ?? 0;
      into[at] = row;
      counts[digit] = at + 1;
    }
    this.order = into;
    this.merged = from;
  }

  private orderTies(report: MateReport, shapes: SnapShapes, n: number): void {
    let start = 0;
    for (let i = 1; i <= n; i++) {
      if (i < n && this.sameHead(this.order[i] ?? 0, this.order[start] ?? 0)) continue;
      if (i - start <= INSERTION_RUN) this.insertionSort(report, shapes, start, i);
      else this.mergeSort(report, shapes, start, i);
      start = i;
    }
  }

  private sameHead(a: number, b: number): boolean {
    return this.family[a] === this.family[b] && this.connector[a] === this.connector[b];
  }

  private insertionSort(report: MateReport, shapes: SnapShapes, lo: number, hi: number): void {
    const order = this.order;
    for (let i = lo + 1; i < hi; i++) {
      const row = order[i] ?? 0;
      let j = i;
      while (j > lo && this.compareTies(report, shapes, row, order[j - 1] ?? 0) < 0) {
        order[j] = order[j - 1] ?? 0;
        j--;
      }
      order[j] = row;
    }
  }

  private mergeSort(report: MateReport, shapes: SnapShapes, lo: number, hi: number): void {
    for (let run = lo; run < hi; run += INSERTION_RUN) {
      this.insertionSort(report, shapes, run, Math.min(run + INSERTION_RUN, hi));
    }
    const order = this.order;
    const merged = this.merged;
    for (let width = INSERTION_RUN; width < hi - lo; width *= 2) {
      for (let left = lo; left < hi; left += 2 * width) {
        const mid = Math.min(left + width, hi);
        const end = Math.min(left + 2 * width, hi);
        let a = left;
        let b = mid;
        let at = left;
        while (a < mid && b < end) {
          const fromA = order[a] ?? 0;
          const fromB = order[b] ?? 0;
          if (this.compareTies(report, shapes, fromB, fromA) < 0) {
            merged[at++] = fromB;
            b++;
          } else {
            merged[at++] = fromA;
            a++;
          }
        }
        while (a < mid) merged[at++] = order[a++] ?? 0;
        while (b < end) merged[at++] = order[b++] ?? 0;
      }
      for (let i = lo; i < hi; i++) order[i] = merged[i] ?? 0;
    }
  }

  private relabel(report: MateReport): void {
    const joints = report.jointCount;
    if (this.label.length < joints)
      this.label = new Int32Array(Math.max(joints, this.label.length * 2));
    this.label.fill(UNLABELLED, 0, joints);
    let next = 0;
    for (let i = 0; i < report.count; i++) {
      const joint = report.joint[this.order[i] ?? 0] ?? 0;
      if (this.label[joint] === UNLABELLED) this.label[joint] = next++;
    }
    this.labelled = next;
  }

  private compareTies(report: MateReport, shapes: SnapShapes, a: number, b: number): number {
    return (
      this.comparePartners(report, a, b) ||
      (report.partnerInstance[a] ?? 0) - (report.partnerInstance[b] ?? 0) ||
      comparePartnerShapes(
        shapes,
        report.partnerShape[a] ?? NO_SHAPE,
        report.partnerShape[b] ?? NO_SHAPE,
      ) ||
      (report.partnerGender[a] ?? 0) - (report.partnerGender[b] ?? 0)
    );
  }

  private comparePartners(report: MateReport, a: number, b: number): number {
    const noneA = (report.partner[a] ?? NO_PARTNER) === NO_PARTNER;
    const noneB = (report.partner[b] ?? NO_PARTNER) === NO_PARTNER;
    if (noneA || noneB) return Number(noneB) - Number(noneA);
    const viewA = this.views[a] ?? null;
    const viewB = this.views[b] ?? null;
    if (!viewA || !viewB) return Number(viewA !== null) - Number(viewB !== null);
    const at = viewA.pose;
    const other = viewB.pose;
    return (
      at.yPlates - other.yPlates ||
      at.x - other.x ||
      at.z - other.z ||
      at.rot - other.rot ||
      (viewA.item < viewB.item ? -1 : viewA.item > viewB.item ? 1 : 0)
    );
  }
}

function comparePartnerShapes(shapes: SnapShapes, a: number, b: number): number {
  if (a === NO_SHAPE || b === NO_SHAPE) return Number(b === NO_SHAPE) - Number(a === NO_SHAPE);
  return shapes.compare(a, b);
}

const canonicalRows = new CanonicalRows();
const NO_MATE_COUNTS: ReadonlyArray<HoverMateCount> = [];

export interface SeatModels {
  placed(owner: number): ModelConnectors | null;
}

const NO_SEAT_MODELS: SeatModels = { placed: () => null };
const SEAT_ENTRY_VALUES = 4;
const SEAT_COUNT_MEMO = 16;
const SEAT_COUNT_KEYS = 3;

class SeatScratch {
  instances = new Float64Array(INITIAL_ROWS);
  instanceCount = 0;
  seats = new Float64Array(INITIAL_ROWS * SEAT_ENTRY_VALUES);
  seatCount = 0;

  reset(): void {
    this.instanceCount = 0;
    this.seatCount = 0;
  }

  addInstance(instance: number): void {
    for (let i = 0; i < this.instanceCount; i++) if (this.instances[i] === instance) return;
    if (this.instanceCount === this.instances.length) {
      const grown = new Float64Array(this.instanceCount * 2);
      grown.set(this.instances);
      this.instances = grown;
    }
    this.instances[this.instanceCount++] = instance;
  }

  addSeat(owner: number, instance: number, shape: number, gender: number): void {
    const seats = this.seats;
    for (let at = 0; at < this.seatCount * SEAT_ENTRY_VALUES; at += SEAT_ENTRY_VALUES) {
      if (
        seats[at] === owner &&
        seats[at + 1] === instance &&
        seats[at + 2] === shape &&
        seats[at + 3] === gender
      ) {
        return;
      }
    }
    if ((this.seatCount + 1) * SEAT_ENTRY_VALUES > seats.length) {
      const grown = new Float64Array(seats.length * 2);
      grown.set(seats);
      this.seats = grown;
    }
    const at = this.seatCount * SEAT_ENTRY_VALUES;
    this.seats[at] = owner;
    this.seats[at + 1] = instance;
    this.seats[at + 2] = shape;
    this.seats[at + 3] = gender;
    this.seatCount++;
  }
}

class SeatCounts {
  private readonly models: Array<ModelConnectors | null> = Array.from(
    { length: SEAT_COUNT_MEMO },
    () => null,
  );
  private readonly keys = new Float64Array(SEAT_COUNT_MEMO * SEAT_COUNT_KEYS);
  private readonly counts = new Int32Array(SEAT_COUNT_MEMO);
  private next = 0;

  count(model: ModelConnectors, instance: number, shape: number, gender: number): number {
    const keys = this.keys;
    for (let e = 0; e < SEAT_COUNT_MEMO; e++) {
      const at = e * SEAT_COUNT_KEYS;
      if (
        this.models[e] === model &&
        keys[at] === instance &&
        keys[at + 1] === shape &&
        keys[at + 2] === gender
      ) {
        return this.counts[e] ?? 0;
      }
    }
    const count = connectorsOfKind(model, instance, shape, gender);
    const e = this.next;
    this.models[e] = model;
    keys[e * SEAT_COUNT_KEYS] = instance;
    keys[e * SEAT_COUNT_KEYS + 1] = shape;
    keys[e * SEAT_COUNT_KEYS + 2] = gender;
    this.counts[e] = count;
    this.next = (e + 1) % SEAT_COUNT_MEMO;
    return count;
  }
}

const JOINT_RANGE_MEMO = 4;
const NO_JOINTS: ReadonlySet<number> = new Set();

class JointRanges {
  private readonly sizes = new Int32Array(JOINT_RANGE_MEMO).fill(-1);
  private readonly ranges: Array<ReadonlySet<number>> = Array.from(
    { length: JOINT_RANGE_MEMO },
    () => NO_JOINTS,
  );
  private next = 0;

  upTo(size: number): ReadonlySet<number> {
    for (let e = 0; e < JOINT_RANGE_MEMO; e++) {
      if (this.sizes[e] === size) return this.ranges[e] ?? NO_JOINTS;
    }
    const range = new Set<number>();
    for (let joint = 0; joint < size; joint++) range.add(joint);
    this.sizes[this.next] = size;
    this.ranges[this.next] = range;
    this.next = (this.next + 1) % JOINT_RANGE_MEMO;
    return range;
  }
}

const seatScratch = new SeatScratch();
const seatCounts = new SeatCounts();
const jointRanges = new JointRanges();

export function mateCounts(
  report: MateReport,
  shapes: SnapShapes,
  studShapes: Pick<ReadonlySet<number>, "has">,
  placedView: PlacedView,
  held: ModelConnectors | null = null,
  seats: SeatModels = NO_SEAT_MODELS,
): ReadonlyArray<HoverMateCount> {
  if (!hasShapedRow(report)) return NO_MATE_COUNTS;
  const rows = canonicalRows;
  rows.sort(report, shapes, placedView);
  const tallies = new Map<number, MateTally>();
  let shapedRows = 0;
  for (let i = 0; i < report.count; i++) {
    const k = rows.order[i] ?? 0;
    const shape = report.shape[k] ?? NO_SHAPE;
    if (shape === NO_SHAPE) continue;
    shapedRows++;
    const gender = report.gender[k] ?? 0;
    const key = shape * 2 + gender;
    let tally = tallies.get(key);
    if (!tally) {
      tally = {
        kind: connectorKind(shapes, shape, gender, studShapes),
        partnerKinds: new Map(),
        connectors: 0,
        joints: NO_JOINTS,
        partners: new Map(),
        inferred: 0,
      };
      tallies.set(key, tally);
    }
    tally.connectors++;
    const partnerShape = report.partnerShape[k] ?? NO_SHAPE;
    const partnerGender = report.partnerGender[k] ?? 0;
    const partnerKey = partnerShape * 2 + partnerGender;
    if (partnerShape !== NO_SHAPE && !tally.partnerKinds.has(partnerKey)) {
      tally.partnerKinds.set(
        partnerKey,
        connectorKind(shapes, partnerShape, partnerGender, studShapes),
      );
    }
    const partner = rows.views[k] ?? null;
    if (partner) tally.partners.set(report.partner[k] ?? NO_PARTNER, partner);
    if (((report.sourceMask[k] ?? 0) & SOURCE_INFERRED) !== 0) tally.inferred++;
  }
  rows.views.fill(null, 0, report.count);
  if (tallies.size === 1 && shapedRows === report.count) {
    for (const tally of tallies.values()) tally.joints = jointRanges.upTo(rows.labelled);
  } else {
    collectJoints(report, rows, tallies);
  }
  return hoverCounts(tallies, report, held, seats);
}

const SLANTED_JOINT_FLOATS = 7;

export function withSlantedMates(
  counts: ReadonlyArray<HoverMateCount>,
  slanted: ArrayLike<number>,
  length: number,
  shapes: SnapShapes,
  studShapes: Pick<ReadonlySet<number>, "has">,
  placedView: PlacedView,
): ReadonlyArray<HoverMateCount> {
  if (length === 0) return counts;
  const added: HoverMateCount[] = [];
  for (let at = 0; at + SLANTED_JOINT_FLOATS <= length; at += SLANTED_JOINT_FLOATS) {
    const partner = placedView(slanted[at + 1] ?? -1);
    const joint = at / SLANTED_JOINT_FLOATS;
    added.push({
      kind: connectorKind(shapes, slanted[at + 3] ?? 0, slanted[at + 4] ?? 0, studShapes),
      partnerKinds: [connectorKind(shapes, slanted[at + 5] ?? 0, slanted[at + 6] ?? 0, studShapes)],
      connectors: 1,
      seatable: 1,
      joints: 1,
      jointIds: new Set([-(joint + 1)]),
      partners: partner === null ? [] : [partner],
      inferred: 0,
    });
  }
  return [...counts, ...added];
}

function hasShapedRow(report: MateReport): boolean {
  for (let k = 0; k < report.count; k++) {
    if ((report.shape[k] ?? NO_SHAPE) !== NO_SHAPE) return true;
  }
  return false;
}

function collectJoints(
  report: MateReport,
  rows: CanonicalRows,
  tallies: ReadonlyMap<number, MateTally>,
): void {
  const joints = new Map<number, Set<number>>();
  for (let i = 0; i < report.count; i++) {
    const k = rows.order[i] ?? 0;
    const shape = report.shape[k] ?? NO_SHAPE;
    if (shape === NO_SHAPE) continue;
    const key = shape * 2 + (report.gender[k] ?? 0);
    let tallyJoints = joints.get(key);
    if (!tallyJoints) {
      tallyJoints = new Set();
      joints.set(key, tallyJoints);
    }
    tallyJoints.add(rows.label[report.joint[k] ?? 0] ?? 0);
  }
  for (const [key, tally] of tallies) tally.joints = joints.get(key) ?? NO_JOINTS;
}

function seatable(
  report: MateReport,
  key: number,
  connectors: number,
  held: ModelConnectors | null,
  seats: SeatModels,
): number {
  if (held === null) return connectors;
  const shape = Math.floor(key / 2);
  const gender = key % 2;
  const scratch = seatScratch;
  scratch.reset();
  for (let k = 0; k < report.count; k++) {
    if ((report.shape[k] ?? NO_SHAPE) !== shape || (report.gender[k] ?? 0) !== gender) continue;
    scratch.addInstance(report.instance[k] ?? NO_INSTANCE);
    const owner = report.partner[k] ?? NO_PARTNER;
    const partnerShape = report.partnerShape[k] ?? NO_SHAPE;
    if (owner === NO_PARTNER || partnerShape === NO_SHAPE) continue;
    scratch.addSeat(
      owner,
      report.partnerInstance[k] ?? NO_INSTANCE,
      partnerShape,
      report.partnerGender[k] ?? 0,
    );
  }
  let heldSeats = 0;
  for (let i = 0; i < scratch.instanceCount; i++) {
    heldSeats += seatCounts.count(held, scratch.instances[i] ?? NO_INSTANCE, shape, gender);
  }
  let placedSeats = 0;
  for (let at = 0; at < scratch.seatCount * SEAT_ENTRY_VALUES; at += SEAT_ENTRY_VALUES) {
    const model = seats.placed(scratch.seats[at] ?? NO_PARTNER);
    if (model === null) continue;
    placedSeats += seatCounts.count(
      model,
      scratch.seats[at + 1] ?? NO_INSTANCE,
      scratch.seats[at + 2] ?? NO_SHAPE,
      scratch.seats[at + 3] ?? 0,
    );
  }
  return Math.max(connectors, Math.min(heldSeats, placedSeats));
}

function hoverCounts(
  tallies: ReadonlyMap<number, MateTally>,
  report: MateReport,
  held: ModelConnectors | null,
  seats: SeatModels,
): ReadonlyArray<HoverMateCount> {
  return [...tallies.entries()].map(([key, tally]) => {
    const partnerKinds = [...tally.partnerKinds.values()];
    return {
      kind: tally.kind,
      partnerKinds,
      connectors: tally.connectors,
      seatable: countsSeats(tally.kind, partnerKinds)
        ? seatable(report, key, tally.connectors, held, seats)
        : tally.connectors,
      joints: tally.joints.size,
      jointIds: tally.joints,
      partners: [...tally.partners.values()],
      inferred: tally.inferred,
    };
  });
}

export type Unsupported =
  | { readonly kind: "tips"; readonly off: PlacedModelView | null }
  | { readonly kind: "below-table" };

function unsupportedReason(unsupported: Unsupported | null, yPlates: number): Reason {
  if (unsupported === null) {
    return reasonFor(yPlates < RESTS_ON_TABLE_Y_PLATES ? REASON.belowTable : CORE_REASON.noSupport);
  }
  switch (unsupported.kind) {
    case "tips":
      return reasonFor(REASON.tipsOff, unsupported.off ? namedWithLayer(unsupported.off) : []);
    case "below-table":
      return reasonFor(REASON.belowTable);
    default: {
      const unhandled: never = unsupported;
      throw new Error(`unhandled support ${String(unhandled)}`);
    }
  }
}

export function hitReason(
  hit: HoverRefusalHit | null,
  yPlates: number = RESTS_ON_TABLE_Y_PLATES,
  unsupported: Unsupported | null = null,
): Reason {
  if (!hit) return unsupportedReason(unsupported, yPlates);
  return {
    code: CORE_REASON.collides,
    subjects: overlapped(hit),
    at: {
      x: (hit.cellX * STUD_LDU + HALF_STUD_LDU) * SIXTEENTHS_PER_LDU,
      y: Math.max(hit.placedBottomLdu, hit.heldBottomLdu) * SIXTEENTHS_PER_LDU,
      z: (hit.cellZ * STUD_LDU + HALF_STUD_LDU) * SIXTEENTHS_PER_LDU,
    },
  };
}

function placedSubject({ id, label, item }: PlacedModelView): Subject {
  return { kind: PLACEMENT_SUBJECT, id, name: label || item };
}

function namedWithLayer(placed: PlacedModelView): Subject[] {
  const model = placedSubject(placed);
  return placed.hiddenLayer === undefined ? [model] : [model, placed.hiddenLayer];
}

function overlappedModel({ placed, hasCopies }: HoverRefusalHit): Subject {
  const model = placedSubject(placed);
  return hasCopies ? { ...model, at: placeOf(placed.pose) } : model;
}

function overlapped(hit: HoverRefusalHit): Subject[] {
  const subjects = [overlappedModel(hit)];
  const piece = hit.inTheWay;
  if (piece !== null) {
    const kind = piece.of === "placed" ? PART_SUBJECT : SUBJECT.held;
    subjects.push({ kind, id: String(piece.instance), name: piece.label });
  }
  const { hiddenLayer } = hit.placed;
  if (hiddenLayer !== undefined) subjects.push(hiddenLayer);
  return subjects;
}

function placeOf({ x, yPlates, z }: LatticePose): Place {
  return {
    x: x * SIXTEENTHS_PER_LDU,
    y: yPlates * PLATE_LDU * SIXTEENTHS_PER_LDU,
    z: z * SIXTEENTHS_PER_LDU,
  };
}

export function liftStrandsReason(stranded: Subject, plate?: Subject): Reason {
  return reasonFor(REASON.replaceStrands, plate ? [stranded, plate] : [stranded]);
}

function onHiddenLayers(
  code: typeof REASON.standsOnHidden | typeof REASON.joinsHidden,
  models: ReadonlyArray<PlacedModelView>,
  told: Set<string>,
): Reason[] {
  const layers = new Map<Subject, Subject[]>();
  for (const model of models) {
    const layer = model.hiddenLayer;
    if (layer === undefined || told.has(model.id)) continue;
    told.add(model.id);
    const subjects = layers.get(layer) ?? [];
    subjects.push(placedSubject(model));
    layers.set(layer, subjects);
  }
  return [...layers].map(([layer, subjects]) => ({
    code,
    subjects: [...subjects, layer],
    remedies: [{ code: REMEDY.showLayer, subjects: [] }],
  }));
}

export function hiddenFootingReasons({
  restsOn,
  mates,
  bridges,
  lifts,
  seam = [],
}: Pick<
  PlacementHover,
  "restsOn" | "mates" | "bridges" | "lifts" | "seam"
>): ReadonlyArray<Reason> {
  const told = new Set(lifts.map(({ id }) => id));
  const trackJoined = seam.flatMap(({ partner, endsJoined }) =>
    partner !== null && endsJoined > 0 ? [partner] : [],
  );
  const beside = new Set(trackJoined.map(({ id }) => id));
  const joined = [
    ...trackJoined,
    ...mates.flatMap((mate) => (mate.joints > 0 ? mate.partners : [])),
    ...bridges.flatMap((bridge) => (bridge.pin === null ? [] : bridge.partners)),
  ];
  return [
    ...onHiddenLayers(
      REASON.standsOnHidden,
      restsOn.filter(({ id }) => !beside.has(id)),
      told,
    ),
    ...onHiddenLayers(REASON.joinsHidden, joined, told),
  ];
}

function connectorsOfKind(
  model: ModelConnectors,
  instance: number,
  shape: number,
  gender: number,
): number {
  const from = model.instanceStart[instance] ?? 0;
  const to = model.instanceStart[instance + 1] ?? from;
  let count = 0;
  for (let c = from; c < to; c++) {
    if (model.shape[c] === shape && model.gender[c] === gender) count++;
  }
  return count;
}
