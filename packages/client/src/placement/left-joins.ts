import type { MateReport } from "@brr/domain";

export function jointsByPartner(report: MateReport): ReadonlyMap<number, number> {
  const joints = new Map<number, Set<number>>();
  for (let k = 0; k < report.count; k++) {
    const partner = report.partner[k] ?? -1;
    if (partner < 0) continue;
    let seen = joints.get(partner);
    if (!seen) {
      seen = new Set();
      joints.set(partner, seen);
    }
    seen.add(report.joint[k] ?? 0);
  }
  const counts = new Map<number, number>();
  for (const [partner, seen] of joints) counts.set(partner, seen.size);
  return counts;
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
