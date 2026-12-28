import { expect, it } from "vitest";
import { ContributorRoster, eventBudget } from "./contributor-roster.ts";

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

it("gives an arriving builder whose colour a builder here already has the next colour nobody has, keeps an arriving colour nobody has, and credits the same builders when the file is added again", () => {
  const roster = new ContributorRoster();
  roster.restore([{ id: 0, name: "Alice", color: BLUE }]);
  const bobsWorld = [{ id: 0, name: "Bob", color: BLUE }];
  const cleosWorld = [
    { id: 0, name: "Cleo", color: BLUE },
    { id: 1, name: "Dev", color: GREEN },
  ];

  const here = (arriving: typeof bobsWorld) => Object.fromEntries(roster.adopt(arriving));
  const bob = here(bobsWorld);
  const cleo = here(cleosWorld);
  const again = [here(bobsWorld), here(cleosWorld)];

  expect(roster.contributors()).toEqual([
    { id: 0, name: "Alice", color: BLUE },
    { id: 1, name: "Bob", color: RED },
    { id: 2, name: "Cleo", color: "#ff7f0e" },
    { id: 3, name: "Dev", color: GREEN },
  ]);
  expect({ bob, cleo, again }).toEqual({
    bob: { 0: 1 },
    cleo: { 0: 2, 1: 3 },
    again: [{ 0: 1 }, { 0: 2, 1: 3 }],
  });
});

it("says an inventory file is too long for a world, by name, and keeps the inventory the builder had", () => {
  const roster = new ContributorRoster();
  roster.restore([{ id: 4, name: "Bob", color: BLUE }]);
  roster.setInventory(4, { name: "bob.csv", csv: "Part,Color,Quantity\n3001,4,2\n" });
  const everyPart = "Part,Color,Quantity\n".concat("3001,4,2\n".repeat(120_000));

  const issues = roster.setInventory(4, { name: "all-parts.csv", csv: everyPart });

  expect(issues.map((issue) => issue.message)).toEqual([
    "all-parts.csv is too long to keep with this world: an inventory holds up to 1,000,000 characters",
  ]);
  expect(roster.contributor(4)?.inventory?.name).toBe("bob.csv");
});

it("takes the inventory a member's file brings, counted from her own models, for the builder of her name here who has none, and counts it in the event budget", () => {
  const roster = new ContributorRoster();
  roster.restore([
    { id: 4, name: "Alice", color: BLUE },
    { id: 5, name: "Bob", color: GREEN },
  ]);
  let edits = 0;
  roster.onEdit(() => edits++);
  const inventory = {
    name: "Alice's parts",
    csv: "Part,Color,Quantity\n3001,4,3\n",
    leftOut: [{ part: "alices-own-arch.dat", color: 4, quantity: 2, kind: "custom" as const }],
  };

  const here = roster.adopt([
    { id: 0, name: "Alice", color: RED, inventory },
    { id: 1, name: "Zoe", color: RED },
  ]);

  expect(Object.fromEntries(here)).toEqual({ 0: 4, 1: 0 });
  expect(roster.contributors()).toEqual([
    { id: 4, name: "Alice", color: BLUE, inventory },
    { id: 5, name: "Bob", color: GREEN },
    { id: 0, name: "Zoe", color: RED },
  ]);
  expect({ budget: eventBudget(roster.contributors())?.total, edits }).toEqual({
    budget: 3,
    edits: 1,
  });
});

it("keeps the inventory a builder has here when a member's file brings another for the same name", () => {
  const roster = new ContributorRoster();
  const mine = { name: "mine.csv", csv: "Part,Color,Quantity\n3001,4,8\n" };
  const shown = [{ id: 4, name: "Alice", color: BLUE, inventory: mine }];
  roster.restore(shown);
  let edits = 0;
  roster.onEdit(() => edits++);

  roster.adopt([
    {
      id: 0,
      name: "Alice",
      color: BLUE,
      inventory: { name: "older.csv", csv: "Part,Color,Quantity\n3001,4,3\n" },
    },
  ]);

  expect(roster.contributors()).toEqual(shown);
  expect(edits).toBe(0);
});
