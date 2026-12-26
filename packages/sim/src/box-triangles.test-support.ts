export function boxTriangles(lo: ReadonlyArray<number>, hi: ReadonlyArray<number>): number[] {
  const corner = (i: number): number[] => [
    i & 1 ? (hi[0] ?? 0) : (lo[0] ?? 0),
    i & 2 ? (hi[1] ?? 0) : (lo[1] ?? 0),
    i & 4 ? (hi[2] ?? 0) : (lo[2] ?? 0),
  ];
  return [
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
  ].flatMap(([a = 0, b = 0, c = 0, d = 0]) => [a, b, c, a, c, d].flatMap(corner));
}
