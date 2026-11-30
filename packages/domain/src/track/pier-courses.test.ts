import { describe, expect, it } from "vitest";
import { pierCourses } from "./pier-courses.ts";

const ANY_STACK = () => true;
const BRICK = 0;
const PLATE = 1;

function plateOnBrickRefused(lower: number, upper: number): boolean {
  return !(lower === BRICK && upper === PLATE);
}

function platesOf(stack: ReadonlyArray<number> | null, plates: ReadonlyArray<number>) {
  return stack?.flatMap((course) => plates[course] ?? []);
}

describe("pierCourses", () => {
  it("stacks every whole-plate height from the fewest courses, taller courses lower", () => {
    const plates = [3, 1];
    for (let height = 1; height <= 60; height++) {
      const stack = platesOf(pierCourses(height, plates, ANY_STACK), plates);
      expect(stack?.reduce((sum, course) => sum + course, 0)).toBe(height);
      expect(stack).toHaveLength(Math.floor(height / 3) + (height % 3));
      expect(stack).toEqual(stack?.toSorted((a, b) => b - a));
    }
  });

  it("uses a shorter course when the tallest would leave more courses to fill", () => {
    const plates = [15, 9, 6, 3, 1];
    expect(platesOf(pierCourses(5, plates, ANY_STACK), plates)).toEqual([3, 1, 1]);
    expect(platesOf(pierCourses(12, plates, ANY_STACK), plates)).toEqual([9, 3]);
    expect(platesOf(pierCourses(18, plates, ANY_STACK), plates)).toEqual([15, 3]);
  });

  it("breaks a tie in course count by the earlier course lower in the stack", () => {
    expect(pierCourses(6, [4, 3, 2, 1], ANY_STACK)).toEqual([0, 2]);
    expect(pierCourses(1, [1, 1], ANY_STACK)).toEqual([0]);
  });

  it("stacks a course only on one whose studs it takes, and finds none when no stack reaches the height", () => {
    const plates = [3, 1];
    expect(platesOf(pierCourses(5, plates, plateOnBrickRefused), plates)).toEqual([1, 1, 1, 1, 1]);
    expect(pierCourses(5, [3, 2], ANY_STACK)).toEqual([0, 1]);
    expect(pierCourses(1, [3, 2], ANY_STACK)).toBeNull();
    expect(pierCourses(0, plates, ANY_STACK)).toBeNull();
  });
});
