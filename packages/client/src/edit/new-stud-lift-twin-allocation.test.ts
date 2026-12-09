import { expect, it } from "vitest";
import {
  NEW_STUD_BUDGET_MS,
  newStudLiftReading,
  settledReading,
} from "./new-stud-lift.test-support.ts";

it(
  "holds my own module on its own baseplate over a field of plates, lifting 4 of them at every new stud, without allocating more per pointer move than the same moves over the bare table, on the layout module's TypeScript twin",
  async () => {
    expect(await newStudLiftReading("twin")).toEqual(settledReading("absent"));
  },
  NEW_STUD_BUDGET_MS + 60_000,
);
