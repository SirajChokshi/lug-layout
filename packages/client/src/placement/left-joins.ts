import type { MateReport } from "@brr/domain";

const FIRST_STAMP = 1;
const LAST_STAMP = 0x7fffffff;

export class JointsByPartner {
  private readonly counts = new Map<number, number>();
  private stamps = new Int32Array(0);
  private stamp = FIRST_STAMP;

  count(report: MateReport): ReadonlyMap<number, number> {
    const { counts } = this;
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
      counts.set(partner, (counts.get(partner) ?? 0) + 1);
    }
    return counts;
  }
}

export function addLeftJoints(
  before: ReadonlyMap<number, number>,
  after: ReadonlyMap<number, number>,
  left: Map<number, number>,
): void {
  for (const [partner, joints] of before) {
    if (after.has(partner)) continue;
    left.set(partner, (left.get(partner) ?? 0) + joints);
  }
}
