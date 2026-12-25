import { expect, it } from "vitest";
import { ContributorRoster } from "./contributor-roster.ts";

const RED = "#d62728";
const BLUE = "#1f77b4";
const GREEN = "#2ca02c";

it("keeps two builders of one name in an arriving file apart, matches each to its own builder here, and adds only those with no match", () => {
  const roster = new ContributorRoster();
  roster.restore([{ id: 4, name: "Bob", color: BLUE }]);
  const arriving = [
    { id: 0, name: "Bob", color: RED },
    { id: 1, name: "Bob", color: BLUE },
    { id: 2, name: "Zoe", color: GREEN },
  ];

  const first = [...roster.adopt(arriving)];
  const again = [...roster.adopt(arriving)];

  const ids = [
    [0, 0],
    [1, 4],
    [2, 1],
  ];
  expect({
    first: first.toSorted(([a], [b]) => a - b),
    again: again.toSorted(([a], [b]) => a - b),
  }).toEqual({
    first: ids,
    again: ids,
  });
  expect(roster.contributors()).toEqual([
    { id: 4, name: "Bob", color: BLUE },
    { id: 0, name: "Bob", color: RED },
    { id: 1, name: "Zoe", color: GREEN },
  ]);
});

it("credits a builder whose colour differs here to the builder of the same name", () => {
  const roster = new ContributorRoster();
  roster.restore([{ id: 4, name: "Bob", color: BLUE }]);

  expect([...roster.adopt([{ id: 0, name: "Bob", color: RED }])]).toEqual([[0, 4]]);
  expect(roster.contributors()).toHaveLength(1);
});
