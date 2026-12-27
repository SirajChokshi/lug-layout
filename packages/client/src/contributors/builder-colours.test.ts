import { expect, it } from "vitest";
import type { GroupLookup } from "../bom/builders.ts";
import { standInOwner } from "../edit/plan-chunks.ts";
import { RecordingPlanScene } from "../edit/plan-scene.test-support.ts";
import { BuilderColours, UNOWNED_COLOUR, type BuilderLayout } from "./builder-colours.ts";
import { ContributorRoster } from "./contributor-roster.ts";

const CLUB = 1;

function groupOwnedBy(owner: number): GroupLookup {
  return { group: (id) => (id === CLUB ? { id, name: "Yard", owner } : undefined) };
}

function colourOf(scene: RecordingPlanScene, model: number): string | null {
  const tint = scene.ownerTints?.tintOf(standInOwner(model)) ?? null;
  return tint === null ? null : `#${tint.toString(16).padStart(6, "0")}`;
}

function layoutOf() {
  const state = {
    version: 0,
    groups: groupOwnedBy(1),
    models: [
      { id: 0, handle: { owner: 0, group: CLUB } },
      { id: 1, handle: { owner: null, group: CLUB } },
      { id: 2, handle: { owner: null, group: null } },
    ],
  };
  const layout: BuilderLayout = {
    modelsVersion: () => state.version,
    models: () => state.models,
    groups: () => state.groups,
  };
  return { state, layout };
}

function setUp() {
  const scene = new RecordingPlanScene();
  const roster = new ContributorRoster();
  roster.add("Ana");
  roster.add("Bo");
  const { state, layout } = layoutOf();
  const camera = { scale: 1 as number | null, planLduPerPx: () => camera.scale };
  const colours = new BuilderColours(camera, roster, scene);
  colours.follow(layout);
  const colour = (id: number) => roster.contributor(id)?.color ?? null;
  return { scene, roster, state, camera, colours, colour };
}

it("gives a model its own builder's colour, else its nearest owned group's, else the unowned grey", () => {
  const { scene, colours, colour } = setUp();
  colours.refresh();
  expect(scene.ownerTints).toBeNull();

  colours.show(true);
  colours.refresh();

  expect([0, 1, 2].map((model) => colourOf(scene, model))).toEqual([
    colour(0),
    colour(1),
    UNOWNED_COLOUR,
  ]);
  expect(colours.view()?.map(({ name, models }) => [name, models])).toEqual([
    ["Ana", 1],
    ["Bo", 1],
    ["No owner", 1],
  ]);
});

it("follows a group's new owner, a recoloured builder and a removed model", () => {
  const { scene, roster, state, colours, colour } = setUp();
  colours.show(true);
  colours.refresh();

  state.groups = groupOwnedBy(0);
  colours.refresh();
  expect(colourOf(scene, 1)).toBe(colour(0));

  roster.update(0, { color: "#123456" });
  colours.refresh();
  expect(colourOf(scene, 1)).toBe("#123456");

  state.models.pop();
  state.version++;
  colours.refresh();
  expect(colours.view()?.map(({ name }) => name)).toEqual(["Ana", "Bo"]);
});

it("shows its key only in the 2D plan and clears the colours when turned off", () => {
  const { scene, camera, colours } = setUp();
  colours.show(true);
  camera.scale = null;
  colours.refresh();
  expect(colours.view()).toBeNull();

  camera.scale = 1;
  colours.refresh();
  expect(colours.view()).not.toBeNull();

  colours.show(false);
  colours.refresh();
  expect(colours.view()).toBeNull();
  expect(scene.ownerTints).toBeNull();
});
