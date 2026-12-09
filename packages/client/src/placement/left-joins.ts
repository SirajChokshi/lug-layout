import type { MateReport } from "@brr/domain";

const FIRST_STAMP = 1;
const LAST_STAMP = 0x7fffffff;
const INITIAL_PARTNERS = 16;

export class PartnerCounts {
  private stamps = new Int32Array(0);
  private slots = new Int32Array(0);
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
    if (partner >= this.stamps.length) this.reach(partner);
    if (this.stamps[partner] === this.stamp) {
      const slot = this.slots[partner] ?? 0;
      this.counts[slot] = (this.counts[slot] ?? 0) + joints;
      return;
    }
    if (this.filled === this.partners.length) this.widen();
    this.stamps[partner] = this.stamp;
    this.slots[partner] = this.filled;
    this.partners[this.filled] = partner;
    this.counts[this.filled] = joints;
    this.filled++;
  }

  has(partner: number): boolean {
    return partner < this.stamps.length && this.stamps[partner] === this.stamp;
  }

  partnerAt(k: number): number {
    return this.partners[k] ?? -1;
  }

  countAt(k: number): number {
    return this.counts[k] ?? 0;
  }

  private reach(partner: number): void {
    const capacity = Math.max(partner + 1, this.stamps.length * 2);
    const stamps = new Int32Array(capacity);
    stamps.set(this.stamps);
    const slots = new Int32Array(capacity);
    slots.set(this.slots);
    this.stamps = stamps;
    this.slots = slots;
  }

  private widen(): void {
    const capacity = this.partners.length * 2;
    const partners = new Int32Array(capacity);
    partners.set(this.partners);
    const counts = new Int32Array(capacity);
    counts.set(this.counts);
    this.partners = partners;
    this.counts = counts;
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
