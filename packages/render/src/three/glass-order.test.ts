import { expect, it } from "vitest";
import { BOX_FLOATS, GlassOrder } from "./glass-order.ts";

type Point = readonly [number, number, number];
type Box = readonly [low: Point, high: Point];

function orderOf(boxes: ReadonlyArray<Box>): GlassOrder {
  return new GlassOrder(Float32Array.from(boxes.flat(2)), boxes.length);
}

function drawnFrom(order: GlassOrder, eye: Point): number[] {
  order.seeFrom(...eye);
  return Array.from(order.drawn);
}

const PLATE = 0;
const BRICK = 1;
const BRICK_ON_PLATE: ReadonlyArray<Box> = [
  [
    [0, 0, 0],
    [240, 12, 80],
  ],
  [
    [10, 8, 20],
    [50, 36, 60],
  ],
];

it("draws a brick over the plate its anti-studs hold when seen from above, though the plate's middle is nearer, and under it when seen from below", () => {
  const order = orderOf(BRICK_ON_PLATE);

  expect({
    above: drawnFrom(order, [400, 200, 40]),
    level: drawnFrom(order, [400, 40, 40]),
    below: drawnFrom(order, [400, -200, 40]),
  }).toEqual({
    above: [PLATE, BRICK],
    level: [PLATE, BRICK],
    below: [BRICK, PLATE],
  });
});

it("says the order changed only when the eye passes a face that turns it round", () => {
  const order = orderOf(BRICK_ON_PLATE);
  const looks: ReadonlyArray<Point> = [
    [400, 200, 40],
    [900, 700, 40],
    [30, 200, 900],
    [30, -200, 900],
    [30, -90, 50],
    [30, 200, 50],
  ];

  expect(looks.map((eye) => order.seeFrom(...eye))).toEqual([
    true,
    false,
    false,
    true,
    false,
    true,
  ]);
});

it("orders from an eye infinitely far off, and by the other axes when it looks square along one", () => {
  const order = orderOf(BRICK_ON_PLATE);

  expect({
    above: drawnFrom(order, [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN]),
    below: drawnFrom(order, [Number.NaN, Number.NEGATIVE_INFINITY, Number.NaN]),
  }).toEqual({ above: [PLATE, BRICK], below: [BRICK, PLATE] });
});

it("compares two boxes along every axis they stand apart on, so three that can't hide each other in a ring aren't put in one", () => {
  const order = orderOf([
    [
      [60, 80, 140],
      [100, 160, 200],
    ],
    [
      [120, 20, 100],
      [220, 60, 140],
    ],
    [
      [60, 80, 80],
      [120, 140, 140],
    ],
  ]);

  expect(drawnFrom(order, [260, 300, 280])).toEqual([1, 2, 0]);
});

const RING: ReadonlyArray<Box> = [
  [
    [0, 0, 0],
    [100, 10, 10],
  ],
  [
    [90, -5, -90],
    [100, 0, 10],
  ],
  [
    [90, -5, -90],
    [100, 100, -80],
  ],
  [
    [0, 5, -90],
    [10, 100, 10],
  ],
];
const IN_FRONT_OF_THE_RING: Box = [
  [10, 70, -40],
  [40, 100, -20],
];

it("draws every box once when each hides the next in a ring, and one that stands in front of them after the one it hides", () => {
  const eye: Point = [500, 500, 500];
  const [front = -1, , , , behind = -1] = [0, 1, 2, 3, 4].map((box) =>
    drawnFrom(orderOf([IN_FRONT_OF_THE_RING, ...RING]), eye).indexOf(box),
  );

  expect(drawnFrom(orderOf(RING), eye).toSorted()).toEqual([0, 1, 2, 3]);
  expect(front).toBeGreaterThan(behind);
});

const LOWER: Box = [
  [0, 0, 0],
  [4, 100, 80],
];
const UPPER: Box = [
  [0, 96, 0],
  [4, 196, 80],
];

it.each([
  { listed: "lower first", boxes: [LOWER, UPPER], above: [0, 1], below: [1, 0] },
  { listed: "upper first", boxes: [UPPER, LOWER], above: [1, 0], below: [0, 1] },
])(
  "draws the nearer of two panes that stand on each other in one plane last, whichever way their ends overlap, $listed",
  ({ boxes, above, below }) => {
    const order = orderOf(boxes);

    expect({
      above: drawnFrom(order, [300, 500, 40]),
      below: drawnFrom(order, [300, -500, 40]),
    }).toEqual({ above, below });
  },
);

const CELLS = 5;
const CELL_LDU = 40;
const FILLED = 0.4;
const EYES = 40;
const RAYS = 400;

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function scatteredBoxes(next: () => number): Box[] {
  return Array.from({ length: CELLS ** 3 }, (_, cell): Box => {
    const at = [cell % CELLS, Math.floor(cell / CELLS) % CELLS, Math.floor(cell / CELLS ** 2)];
    const side = (edge: number) => (axis: number) =>
      (at[axis] ?? 0) * CELL_LDU + edge * CELL_LDU + (edge === 0 ? 1 : -1) * next() * 15;
    const low = side(0);
    const high = side(1);
    return [
      [low(0), low(1), low(2)],
      [high(0), high(1), high(2)],
    ];
  }).filter(() => next() < FILLED);
}

function enters([low, high]: Box, eye: Point, along: Point): number {
  let nearest = 0;
  let farthest = Number.POSITIVE_INFINITY;
  for (const axis of [0, 1, 2] as const) {
    const one = (low[axis] - eye[axis]) / along[axis];
    const other = (high[axis] - eye[axis]) / along[axis];
    nearest = Math.max(nearest, Math.min(one, other));
    farthest = Math.min(farthest, Math.max(one, other));
  }
  return nearest < farthest ? nearest : Number.POSITIVE_INFINITY;
}

it.each([1, 2, 3])(
  "draws the boxes along any ray farthest first, from eyes round, over and among scattered boxes, seed %i",
  (seed) => {
    const next = seeded(seed);
    const boxes = scatteredBoxes(next);
    const order = orderOf(boxes);
    const spread = CELLS * CELL_LDU;
    const place = (reach: number): Point => [
      (next() * (1 + 2 * reach) - reach) * spread,
      (next() * (1 + 2 * reach) - reach) * spread,
      (next() * (1 + 2 * reach) - reach) * spread,
    ];
    const wrong: string[] = [];
    let crossings = 0;
    for (let e = 0; e < EYES; e++) {
      const eye = place(e % 2);
      const drawn = drawnFrom(order, eye);
      for (let r = 0; r < RAYS; r++) {
        const target = place(0);
        const along: Point = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
        const met = drawn
          .map((item) => enters(boxes[item] ?? [eye, eye], eye, along))
          .filter((distance) => distance < Number.POSITIVE_INFINITY);
        crossings += met.length;
        if (met.some((distance, i) => distance > (met[i - 1] ?? Number.POSITIVE_INFINITY))) {
          wrong.push(`eye ${eye.join(" ")} along ${along.join(" ")}`);
        }
      }
    }

    expect(boxes.length * BOX_FLOATS).toBeGreaterThan(200);
    expect(crossings).toBeGreaterThan(EYES * RAYS);
    expect(wrong).toEqual([]);
  },
);
