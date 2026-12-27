import { ObstacleSkips } from "@brr/domain";
import { expect, it } from "vitest";
import { BoxCells, IdMarks } from "./box-cells.ts";
import { seeded } from "./stroke-corpus.test-support.ts";

const BOX_FLOATS = 4;
const LAYERS = 300;
const MOST_BOXES = 80;
const ASKED = 8;

function randomBoxes(random: () => number, count: number): Float64Array {
  const boxes = new Float64Array(count * BOX_FLOATS);
  for (let at = 0; at < boxes.length; at += BOX_FLOATS) {
    const x = Math.floor(random() * 800) - 400;
    const z = Math.floor(random() * 800) - 400;
    boxes.set([x, z, x + Math.floor(random() * 120), z + Math.floor(random() * 120)], at);
  }
  return boxes;
}

function meetingOneByOne(boxes: Float64Array, asked: Float64Array): number[] {
  const met: number[] = [];
  for (let id = 0; id < boxes.length / BOX_FLOATS; id++) {
    const at = id * BOX_FLOATS;
    const apart =
      (boxes[at] ?? 0) > (asked[2] ?? 0) ||
      (asked[0] ?? 0) > (boxes[at + 2] ?? 0) ||
      (boxes[at + 1] ?? 0) > (asked[3] ?? 0) ||
      (asked[1] ?? 0) > (boxes[at + 3] ?? 0);
    if (!apart) met.push(id);
  }
  return met;
}

it("names each box that meets or touches the asked one once, as reading every box does", () => {
  const near = new ObstacleSkips();
  const random = seeded(1);
  const named: number[][] = [];
  const wanted: number[][] = [];
  for (let layer = 0; layer < LAYERS; layer++) {
    const boxes = randomBoxes(random, Math.floor(random() * MOST_BOXES));
    const cells = new BoxCells(boxes);
    const asked = randomBoxes(random, ASKED);
    for (let at = 0; at < asked.length; at += BOX_FLOATS) {
      const one = asked.slice(at, at + BOX_FLOATS);
      cells.near(one, near);
      named.push(Array.from(near.ids.subarray(0, near.length)).toSorted((a, b) => a - b));
      wanted.push(meetingOneByOne(boxes, one));
    }
  }

  expect(named).toEqual(wanted);
  expect(wanted.filter((met) => met.length > 1).length).toBeGreaterThan(LAYERS);
});

it("knows only the marks of the round under way", () => {
  const marks = new IdMarks();
  marks.begin(3);
  marks.mark(0, true);
  marks.mark(2, false);
  const first = [0, 1, 2].map((id) => [marks.known(id), marks.has(id)]);
  marks.begin(3);

  expect({ first, second: [0, 1, 2].map((id) => marks.known(id)) }).toEqual({
    first: [
      [true, true],
      [false, false],
      [true, false],
    ],
    second: [false, false, false],
  });
});
