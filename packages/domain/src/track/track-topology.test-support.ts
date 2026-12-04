import type { TrackLinkTopology } from "./track-link-blocks.ts";

export interface Link {
  readonly a: number;
  readonly b: number;
  readonly placement: number;
}

export interface Topology extends TrackLinkTopology {
  readonly links: ReadonlyArray<Link>;
}

export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

const PIECE_ROUTES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[0, 1]],
  [
    [0, 1],
    [0, 2],
  ],
  [
    [0, 1],
    [2, 3],
  ],
];
const ANY_ROUTES = PIECE_ROUTES.length;

function pieceRoutes(next: () => number): ReadonlyArray<readonly [number, number]> {
  const kind = next() % (PIECE_ROUTES.length + 1);
  if (kind !== ANY_ROUTES) return PIECE_ROUTES[kind] ?? [];
  const ends = 1 + (next() % 4);
  const routes: Array<readonly [number, number]> = [];
  for (let a = 0; a < ends; a++) {
    for (let b = a + 1; b < ends; b++) if (next() % 2 === 0) routes.push([a, b]);
  }
  return routes.length > 0 ? routes : [[0, 0]];
}

export function randomTopology(next: () => number): Topology {
  const placementCount = 1 + (next() % 6);
  const endPlacement: number[] = [];
  const links: Link[] = [];
  for (let p = 0; p < placementCount; p++) {
    const first = endPlacement.length;
    const routes = pieceRoutes(next);
    const ends = 1 + Math.max(...routes.flat());
    for (let e = 0; e < ends; e++) endPlacement.push(p);
    for (const [a, b] of routes) {
      if (a !== b) links.push({ a: first + a, b: first + b, placement: p });
    }
  }
  const routes = links.length;
  const endPartner = new Int32Array(endPlacement.length).fill(-1);
  const order = endPlacement.map((_, end) => end);
  for (let i = order.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [order[i], order[j]] = [order[j] ?? 0, order[i] ?? 0];
  }
  for (let i = 0; i + 1 < order.length; i += 2) {
    const a = order[i] ?? 0;
    const b = order[i + 1] ?? 0;
    if (next() % 3 === 0) continue;
    endPartner[a] = b;
    endPartner[b] = a;
    links.push({ a: Math.min(a, b), b: Math.max(a, b), placement: -1 });
  }
  const from: number[] = [];
  const to: number[] = [];
  const placementOfEdge: number[] = [];
  for (const { a, b, placement } of links.slice(0, routes)) {
    from.push(a, b);
    to.push(b, a);
    placementOfEdge.push(placement, placement);
  }
  return {
    links,
    placementCount,
    endPlacement: Int32Array.from(endPlacement),
    endPartner,
    edgeFromEnd: Int32Array.from(from),
    edgeToEnd: Int32Array.from(to),
    edgePlacement: Int32Array.from(placementOfEdge),
  };
}

export function simpleCycles(links: ReadonlyArray<Link>, ends: number): ReadonlyArray<number> {
  const cycles: number[] = [];
  const degree = new Int32Array(ends);
  for (let mask = 1; mask < 1 << links.length; mask++) {
    degree.fill(0);
    links.forEach((link, k) => {
      if ((mask & (1 << k)) === 0) return;
      degree[link.a] = (degree[link.a] ?? 0) + 1;
      degree[link.b] = (degree[link.b] ?? 0) + 1;
    });
    if (degree.some((d) => d !== 0 && d !== 2)) continue;
    const start = links.findIndex((_, k) => (mask & (1 << k)) !== 0);
    let reached = 1 << start;
    for (let grew = true; grew;) {
      grew = false;
      links.forEach((link, k) => {
        if ((mask & (1 << k)) === 0 || (reached & (1 << k)) !== 0) return;
        const touches = links.some(
          (other, j) =>
            (reached & (1 << j)) !== 0 &&
            [other.a, other.b].some((end) => end === link.a || end === link.b),
        );
        if (touches) {
          reached |= 1 << k;
          grew = true;
        }
      });
    }
    if (reached === mask) cycles.push(mask);
  }
  return cycles;
}

export interface CycleBlocks {
  readonly cycles: ReadonlyArray<number>;
  readonly blockOf: (link: number) => number;
}

export function cycleBlocks(topology: Topology): CycleBlocks {
  const { links } = topology;
  const cycles = simpleCycles(links, topology.endPlacement.length);
  const parent = links.map((_, k) => k);
  const blockOf = (k: number): number => {
    let at = k;
    while (parent[at] !== at) at = parent[at] ?? at;
    return at;
  };
  for (const cycle of cycles) {
    const members = links.map((_, k) => k).filter((k) => (cycle & (1 << k)) !== 0);
    for (const k of members) parent[blockOf(k)] = blockOf(members[0] ?? k);
  }
  return { cycles, blockOf };
}

export function blockPlacements(topology: Topology, blocks: CycleBlocks, block: number): number[] {
  return [
    ...new Set(
      topology.links.flatMap((link, k) =>
        link.placement >= 0 && blocks.blockOf(k) === block ? [link.placement] : [],
      ),
    ),
  ].toSorted((a, b) => a - b);
}
