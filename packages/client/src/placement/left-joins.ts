import type { MateReport } from "@brr/domain";

const FIRST_STAMP = 1;
const LAST_STAMP = 0x7fffffff;
const INITIAL_PARTNERS = 16;
const CELLS_PER_PARTNER = 2;
const SPREAD = 0x9e3779b1;
const SPREAD_FOLD = 15;

export class PartnerCounts {
  private stamps = new Int32Array(INITIAL_PARTNERS * CELLS_PER_PARTNER);
  private slots = new Int32Array(INITIAL_PARTNERS * CELLS_PER_PARTNER);
  private stamp = FIRST_STAMP;
  private partners = new Int32Array(INITIAL_PARTNERS);
  private counts = new Int32Array(INITIAL_PARTNERS);
  private filled = 0;

  get size(): number {
    return this.filled;
  }

  clear(): void {
    if (this.stamp === LAST_STAMP) {
      this.stamps.fill(0);
      this.stamp = FIRST_STAMP;
    } else {
      this.stamp++;
    }
    this.filled = 0;
  }

  add(partner: number, joints: number): void {
    let cell = this.cellOf(partner);
    if (this.stamps[cell] === this.stamp) {
      const slot = this.slots[cell] ?? 0;
      this.counts[slot] = (this.counts[slot] ?? 0) + joints;
      return;
    }
    if (this.filled === this.partners.length) {
      this.widen();
      cell = this.cellOf(partner);
    }
    this.stamps[cell] = this.stamp;
    this.slots[cell] = this.filled;
    this.partners[this.filled] = partner;
    this.counts[this.filled] = joints;
    this.filled++;
  }

  has(partner: number): boolean {
    return this.stamps[this.cellOf(partner)] === this.stamp;
  }

  partnerAt(k: number): number {
    return this.partners[k] ?? -1;
  }

  countAt(k: number): number {
    return this.counts[k] ?? 0;
  }

  private cellOf(partner: number): number {
    const mask = this.stamps.length - 1;
    const spread = Math.imul(partner, SPREAD);
    let cell = (spread ^ (spread >>> SPREAD_FOLD)) & mask;
    while (this.stamps[cell] === this.stamp && this.partners[this.slots[cell] ?? 0] !== partner) {
      cell = (cell + 1) & mask;
    }
    return cell;
  }

  private widen(): void {
    const capacity = this.partners.length * 2;
    const partners = new Int32Array(capacity);
    partners.set(this.partners);
    const counts = new Int32Array(capacity);
    counts.set(this.counts);
    this.partners = partners;
    this.counts = counts;
    this.stamps = new Int32Array(capacity * CELLS_PER_PARTNER);
    this.slots = new Int32Array(capacity * CELLS_PER_PARTNER);
    this.stamp = FIRST_STAMP;
    for (let slot = 0; slot < this.filled; slot++) {
      const cell = this.cellOf(partners[slot] ?? 0);
      this.stamps[cell] = this.stamp;
      this.slots[cell] = slot;
    }
  }
}

export class JointsByPartner {
  private readonly partners = new PartnerCounts();
  private stamps = new Int32Array(0);
  private stamp = FIRST_STAMP;

  count(report: MateReport): PartnerCounts {
    const counts = this.partners;
    counts.clear();
    if (this.stamps.length < report.jointCount) {
      this.stamps = new Int32Array(report.jointCount);
      this.stamp = FIRST_STAMP;
    } else if (this.stamp === LAST_STAMP) {
      this.stamps.fill(0);
      this.stamp = FIRST_STAMP;
    }
    const stamp = this.stamp++;
    for (let k = 0; k < report.count; k++) {
      const partner = report.partner[k] ?? -1;
      const joint = report.joint[k] ?? 0;
      if (partner < 0 || this.stamps[joint] === stamp) continue;
      this.stamps[joint] = stamp;
      counts.add(partner, 1);
    }
    return counts;
  }
}

export function addLeftJoints(
  before: PartnerCounts,
  after: PartnerCounts,
  left: PartnerCounts,
): void {
  for (let k = 0; k < before.size; k++) {
    const partner = before.partnerAt(k);
    if (after.has(partner)) continue;
    left.add(partner, before.countAt(k));
  }
}
