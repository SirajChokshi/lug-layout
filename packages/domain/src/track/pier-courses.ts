const BOTTOM = -1;

export type CourseStacks = (lower: number, upper: number) => boolean;

function better(a: ReadonlyArray<number>, b: ReadonlyArray<number> | null): boolean {
  if (b === null) return true;
  if (a.length !== b.length) return a.length < b.length;
  for (let i = 0; i < a.length; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

export function pierCourses(
  heightPlates: number,
  coursePlates: ReadonlyArray<number>,
  stacks: CourseStacks,
): ReadonlyArray<number> | null {
  if (!Number.isInteger(heightPlates) || heightPlates <= 0) return null;
  if (coursePlates.some((plates) => !Number.isInteger(plates) || plates <= 0)) return null;
  const memo = new Map<string, ReadonlyArray<number> | null>();
  const fewest = (rest: number, below: number): ReadonlyArray<number> | null => {
    if (rest === 0) return [];
    const key = `${rest}:${below}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let best: ReadonlyArray<number> | null = null;
    for (let course = Math.max(below, 0); course < coursePlates.length; course++) {
      const plates = coursePlates[course] ?? 0;
      if (plates > rest || (below !== BOTTOM && !stacks(below, course))) continue;
      const above = fewest(rest - plates, course);
      if (above === null) continue;
      const stack = [course, ...above];
      if (better(stack, best)) best = stack;
    }
    memo.set(key, best);
    return best;
  };
  return fewest(heightPlates, BOTTOM);
}
