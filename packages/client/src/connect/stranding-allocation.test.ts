import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import type { LatticePose } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { Container } from "inversify";
import { beforeAll, describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { installTestLayoutKernel } from "../layout/layout-module.test-support.ts";
import { fixtureBundleFetcher } from "../edit/fixture-model.test-support.ts";
import {
  CONNECTION_SOLVER,
  CONNECTOR_TABLES,
  PLACEABLE_CATALOG,
  PLACEMENT_SEARCH,
} from "../tokens.ts";
import { FrozenTechnic } from "./frozen-technic.ts";
import { partBoxes } from "./part-boxes.ts";
import { FrozenVolumes } from "./placeable-volumes.ts";
import { placementChoice, type IPlacementSearch } from "./placement-search.ts";
import { StudSolids } from "./stud-solids.ts";

const WINDOW_CALLS = 2_000;
const WARM_WINDOWS = 20;
const WINDOWS = 7;
const CONFIRM_CALLS = 200_000;
const LEAK_EVERY = 100;
const SCENE_TIMEOUT_MS = 120_000;
const WINDOWS_TIMEOUT_MS = 120_000;
const QUIET: HeapAllocation = { young: 0, old: 0, collections: 0 };
const BASEPLATE = 100;
const SEATED = [101, 102, 103];
const STACKED = 104;
const TABLE_Y_PLATES = 0;
const BRICK_PLATES = 3;
const OFFICIAL_BASEPLATE = "generated:baseplate-3811";
const OFFICIAL_BRICK = "generated:brick-2x4";
const NO_INSTANCES = { count: 0, partIndex: [], matrices: new Float64Array(0) };

type LiftScene = Awaited<ReturnType<typeof liftScene>>;

function windowsOf(run: () => void): ReadonlyArray<HeapAllocation> {
  return allocationWindows(run, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
    confirmCalls: CONFIRM_CALLS,
  });
}

async function liftScene() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  await installTestLayoutKernel(container);
  container.rebind(ASSET_FETCHER).toConstantValue(fixtureBundleFetcher());
  const catalog = container.get(PLACEABLE_CATALOG);
  await catalog.start(await container.get(PART_BUNDLE_LOADER).loadIndex("standard"));
  const tables = container.get(CONNECTOR_TABLES);
  const search = container.get(PLACEMENT_SEARCH);
  const piece = async (item: string) => {
    const placeable = await catalog.load(catalog.itemRefId(item) ?? -1);
    const { tables: parts } = await tables.load(placeable);
    const model = search.model(parts, placeable.partTransforms, []);
    const boxes = partBoxes(placeable.partBoxes, container.get(CONNECTION_SOLVER).engine.kernel);
    return {
      model,
      volumes: FrozenVolumes.ofPlaceable(placeable, container.get(CONNECTION_SOLVER).engine.kernel),
      boxes,
      technic: FrozenTechnic.ofParts(
        catalog.parts().map((part) => part.technic),
        placeable.partTransforms,
        boxes,
      ),
      studs: StudSolids.of({
        kernel: container.get(CONNECTION_SOLVER).engine.kernel,
        instances: NO_INSTANCES,
        parts: [],
        tables: [],
        primitiveBoxes: [],
        model,
      }),
    };
  };
  const baseplate = await piece(OFFICIAL_BASEPLATE);
  const brick = await piece(OFFICIAL_BRICK);
  const yPlates = new Int32Array(STACKED + 1);
  const place = (owner: number, held: typeof brick, pose: LatticePose): void => {
    search.add(owner, held, pose, "item");
    yPlates[owner] = pose.yPlates;
  };
  const seat = (owner: number, x: number, z: number, onYPlates: number): LatticePose => {
    const choice = placementChoice();
    const at = { x, z, yPlates: onYPlates, rot: 0, cells: 1, plates: 1, turns: 1 };
    search.search(
      brick,
      { ...at, radiusLdu: STUD_LDU, firstTurn: 0 },
      TABLE_Y_PLATES,
      null,
      choice,
    );
    if (!choice.accepted || choice.votes === 0)
      throw new Error(`no seat for ${owner} near ${x}, ${z}`);
    const pose = { x: choice.x, z: choice.z, yPlates: choice.yPlates, rot: choice.rot };
    place(owner, brick, pose);
    return pose;
  };
  place(BASEPLATE, baseplate, { x: 0, z: 0, yPlates: TABLE_Y_PLATES, rot: 0 });
  const first = seat(SEATED[0] ?? 0, 2 * STUD_LDU, 2 * STUD_LDU, TABLE_Y_PLATES);
  seat(SEATED[1] ?? 0, 8 * STUD_LDU, 2 * STUD_LDU, TABLE_Y_PLATES);
  seat(SEATED[2] ?? 0, 2 * STUD_LDU, 8 * STUD_LDU, TABLE_Y_PLATES);
  seat(STACKED, first.x, first.z, first.yPlates + BRICK_PLATES);
  return { search, restsOnTable: (owner: number) => (yPlates[owner] ?? 0) <= TABLE_Y_PLATES };
}

function liftChecks(search: IPlacementSearch, restsOnTable: (owner: number) => boolean) {
  const lifts: ReadonlyArray<ReadonlySet<number>> = [
    new Set([SEATED[1] ?? 0]),
    new Set([SEATED[0] ?? 0]),
    new Set([SEATED[0] ?? 0, STACKED]),
    new Set([SEATED[1] ?? 0, SEATED[2] ?? 0]),
  ];
  let next = 0;
  return () => {
    search.strandedByRemoval(lifts[next] ?? lifts[0] ?? new Set(), restsOnTable);
    next = (next + 1) % lifts.length;
  };
}

describe("PlacementSearch stranding checks on the lift path", () => {
  let scene: LiftScene;

  beforeAll(async () => {
    scene = await liftScene();
  }, SCENE_TIMEOUT_MS);

  it(
    "checks what lifting covered bricks off an official 3811 would strand for 0 young and 0 old bytes in every window once warm and confirmed",
    () => {
      const { search, restsOnTable } = scene;
      const answers = [
        search.strandedByRemoval(new Set([SEATED[1] ?? 0]), restsOnTable),
        search.strandedByRemoval(new Set([SEATED[0] ?? 0]), restsOnTable),
        search.strandedByRemoval(new Set([SEATED[0] ?? 0, STACKED]), restsOnTable),
      ];

      const lifting = windowsOf(liftChecks(search, restsOnTable));

      expect({ answers, lifting }).toEqual({
        answers: [{ kind: "none" }, { kind: "stranded", placement: STACKED }, { kind: "none" }],
        lifting: Array.from({ length: WINDOWS }, () => QUIET),
      });
    },
    WINDOWS_TIMEOUT_MS,
  );

  it(
    "reads a sparse leak of one small object every 100th lift check in every window",
    () => {
      const { search, restsOnTable } = scene;
      const check = liftChecks(search, restsOnTable);
      const kept: object[] = [];
      let calls = 0;

      const leaking = windowsOf(() => {
        check();
        calls++;
        if (calls % LEAK_EVERY === 0) kept[0] = { calls, leak: true };
      });

      expect(leaking.map(({ young, collections }) => young > 0 && collections === 0)).toEqual(
        Array.from({ length: WINDOWS }, () => true),
      );
    },
    WINDOWS_TIMEOUT_MS,
  );
});
