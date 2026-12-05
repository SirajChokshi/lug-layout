import type { LduRect } from "@brr/domain";
import type { PlanRowSegment } from "./plan-service.ts";

export interface NumberedRow {
  readonly segment: PlanRowSegment;
  readonly name: string;
  readonly run: number;
  readonly box: LduRect;
}

class Groups {
  private readonly parent: Int32Array;

  constructor(count: number) {
    this.parent = Int32Array.from({ length: count }, (_, i) => i);
  }

  root(of: number): number {
    let at = of;
    while ((this.parent[at] ?? at) !== at) at = this.parent[at] ?? at;
    for (let step = of; step !== at;) {
      const up = this.parent[step] ?? at;
      this.parent[step] = at;
      step = up;
    }
    return at;
  }

  join(a: number, b: number): void {
    const [ra, rb] = [this.root(a), this.root(b)];
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

function edgeKey(name: string, at: number): string {
  return `${name}\u0000${at}`;
}

function indexed(rows: ReadonlyArray<NumberedRow>, edge: (box: LduRect) => number) {
  const byEdge = new Map<string, number[]>();
  rows.forEach((row, i) => {
    if (row.segment !== "model") return;
    const key = edgeKey(row.name, edge(row.box));
    const listed = byEdge.get(key);
    if (listed) listed.push(i);
    else byEdge.set(key, [i]);
  });
  return byEdge;
}

function spansOverlap(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  return Math.min(aMax, bMax) > Math.max(aMin, bMin);
}

export function placementNumbers(rows: ReadonlyArray<NumberedRow>): Int32Array {
  const groups = new Groups(rows.length);
  const leftEdges = indexed(rows, (box) => box.minX);
  const topEdges = indexed(rows, (box) => box.minZ);
  const firstOfRun = new Map<number, number>();
  rows.forEach((row, i) => {
    if (row.segment === "track") {
      const first = firstOfRun.get(row.run);
      if (first === undefined) firstOfRun.set(row.run, i);
      else groups.join(first, i);
      return;
    }
    const { box } = row;
    for (const j of leftEdges.get(edgeKey(row.name, box.maxX)) ?? []) {
      const other = rows[j]?.box;
      if (other && spansOverlap(box.minZ, box.maxZ, other.minZ, other.maxZ)) groups.join(i, j);
    }
    for (const j of topEdges.get(edgeKey(row.name, box.maxZ)) ?? []) {
      const other = rows[j]?.box;
      if (other && spansOverlap(box.minX, box.maxX, other.minX, other.maxX)) groups.join(i, j);
    }
  });
  const numbers = new Int32Array(rows.length);
  const numberOfRoot = new Map<number, number>();
  rows.forEach((_, i) => {
    const root = groups.root(i);
    const known = numberOfRoot.get(root);
    const number = known ?? numberOfRoot.size + 1;
    if (known === undefined) numberOfRoot.set(root, number);
    numbers[i] = number;
  });
  return numbers;
}
