import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import type { LatticePose } from "@brr/domain";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { catalogBody } from "../layout/boxed-volumes.test-support.ts";
import { installTestLayoutKernel } from "../layout/layout-module.test-support.ts";
import { fixtureBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { CONNECTION_SOLVER, PLACEABLE_CATALOG, PLACEMENT_SEARCH } from "../tokens.ts";
import { placementChoice } from "./placement-search.ts";

const LAID_STUDS = (1 << 30) - 1;
const SEATED = 1;
const TABLE_Y_PLATES = 0;
const BRICK_PLATES = 3;
const OFFICIAL_BRICK = "generated:brick-2x4";
const SCENE_TIMEOUT_MS = 120_000;

it(
  "checks what removing a laid support strands without inserting into or removing from the connection solver: an official 2 × 4 brick seated only on the studs of a laid support is stranded, and still holds on those studs after the check",
  async () => {
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
    await installTestLayoutKernel(container);
    container.rebind(ASSET_FETCHER).toConstantValue(fixtureBundleFetcher());
    const catalog = container.get(PLACEABLE_CATALOG);
    await catalog.start(await container.get(PART_BUNDLE_LOADER).loadIndex("standard"));
    const search = container.get(PLACEMENT_SEARCH);
    const solver = container.get(CONNECTION_SOLVER);
    const brick = await catalogBody(container, OFFICIAL_BRICK);
    const laid = await catalogBody(container, OFFICIAL_BRICK);
    search.insertFixed(LAID_STUDS, laid.model);
    const choice = placementChoice();
    const near = { x: 0, z: 0, yPlates: BRICK_PLATES, rot: 0, cells: 1, plates: 1, turns: 1 };
    search.search(brick, { ...near, radiusLdu: 0, firstTurn: 0 }, TABLE_Y_PLATES, null, choice);
    const seat: LatticePose = {
      x: choice.x,
      z: choice.z,
      yPlates: choice.yPlates,
      rot: choice.rot,
    };
    search.add(SEATED, brick, seat, "item");
    const restsOnTable = (owner: number) => owner === SEATED && seat.yPlates <= TABLE_Y_PLATES;
    let solverEdits = 0;
    const insert = solver.insert.bind(solver);
    const remove = solver.remove.bind(solver);
    solver.insert = (model, pose, owner) => {
      solverEdits++;
      insert(model, pose, owner);
    };
    solver.remove = (model, pose, owner) => {
      solverEdits++;
      remove(model, pose, owner);
    };
    const stranding = search.strandedByRemoval(new Set([LAID_STUDS]), restsOnTable);
    const strandedAgain = search.strandedByRemoval(new Set([LAID_STUDS]), restsOnTable);
    solver.insert = insert;
    solver.remove = remove;

    expect({
      seatedOnTheLaidStuds: choice.accepted && choice.votes > 0 && seat.yPlates === BRICK_PLATES,
      stranding,
      strandedAgain,
      solverEdits,
      stillHolds: search.holdingMates(SEATED) > 0,
    }).toEqual({
      seatedOnTheLaidStuds: true,
      stranding: { kind: "stranded", placement: SEATED },
      strandedAgain: { kind: "stranded", placement: SEATED },
      solverEdits: 0,
      stillHolds: true,
    });
  },
  SCENE_TIMEOUT_MS,
);
