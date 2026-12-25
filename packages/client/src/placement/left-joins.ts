import type { MateReport } from "@brr/domain";

const FIRST_STAMP = 1;
const LAST_STAMP = 0x7fffffff;
const INITIAL_PARTNERS = 16;
const SLOTS_PER_PARTNER = 2;
const HASH_MULTIPLIER = 0x9e3779b1;

export class PartnerCounts {
  private stamp = FIRST_STAMP;
  private partners = new Int32Array(INITIAL_PARTNERS);
  private counts = new Int32Array(INITIAL_PARTNERS);
  private filled = 0;
  private slotStamps = new Int32Array(INITIAL_PARTNERS * SLOTS_PER_PARTNER);
  private slotRows = new Int32Array(INITIAL_PARTNERS * SLOTS_PER_PARTNER);

  get size(): number {
    return this.filled;
  }

  clear(): void {
    if (this.stamp === LAST_STAMP) {
      this.slotStamps.fill(0);
      this.stamp = FIRST_STAMP;
    } else {
      this.stamp++;
    }
    this.filled = 0;
  }

  add(partner: number, joints: number): void {
    let slot = this.slotOf(partner);
    if (this.slotStamps[slot] === this.stamp) {
      const row = this.slotRows[slot] ?? 0;
      this.counts[row] = (this.counts[row] ?? 0) + joints;
      return;
    }
    if (this.filled === this.partners.length) {
      this.widen();
      slot = this.slotOf(partner);
    }
    this.slotStamps[slot] = this.stamp;
    this.slotRows[slot] = this.filled;
    this.partners[this.filled] = partner;
    this.counts[this.filled] = joints;
    this.filled++;
  }

  has(partner: number): boolean {
    return this.slotStamps[this.slotOf(partner)] === this.stamp;
  }

  partnerAt(k: number): number {
    return this.partners[k] ?? -1;
  }

  countAt(k: number): number {
    return this.counts[k] ?? 0;
  }

  private slotOf(partner: number): number {
    const slots = this.slotRows.length;
    let slot = Math.imul(partner, HASH_MULTIPLIER) >>> (Math.clz32(slots) + 1);
    while (
      this.slotStamps[slot] === this.stamp &&
      this.partners[this.slotRows[slot] ?? 0] !== partner
    ) {
      slot = (slot + 1) & (slots - 1);
    }
    return slot;
  }

  private widen(): void {
    const capacity = this.partners.length * 2;
    const partners = new Int32Array(capacity);
    partners.set(this.partners);
    const counts = new Int32Array(capacity);
    counts.set(this.counts);
    this.partners = partners;
    this.counts = counts;
    this.slotStamps = new Int32Array(capacity * SLOTS_PER_PARTNER);
    this.slotRows = new Int32Array(capacity * SLOTS_PER_PARTNER);
    for (let row = 0; row < this.filled; row++) {
      const slot = this.slotOf(partners[row] ?? 0);
      this.slotStamps[slot] = this.stamp;
      this.slotRows[slot] = row;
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
