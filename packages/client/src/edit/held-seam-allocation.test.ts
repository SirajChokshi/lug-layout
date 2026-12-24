import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { measureSteady } from "@brr/config/allocation";
import type { KernelSeam, LatticePose } from "@brr/domain";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import {
  CONNECTION_SOLVER,
  EDITOR,
  MODEL_IMPORTER,
  PLACEABLE_CATALOG,
  PLACEMENT_SEARCH,
  TRACK_END_FINDER,
} from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { HeldSeam } from "./held-seam.ts";

const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const MODULE_LDU = 640;
const APRON_LDU = 20;
const TWELVE_STUDS_LDU = 240;
const BAKERY = 7;
const APRON_HALT = 3;
const MARKET_STREET = 5;
const APRON_ROW_Z = 4000;
const MARKET_ROW_X = 4000;
const QUARTER_TURN_BACK = 3;
const SWEEP_STEPS = 8;
const EDGE_STEPS = 6;
const BAKERY_EDGE_LDU = 420;
const AXLE_HOLDER = 9;
const AXLE_THROUGH_A_HOLE = [
  "0 My axle through a hole",
  "0 Name: my-axle-through-a-hole.ldr",
  "0 Author: lug-layout test (a user's file written at test time from official parts)",
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3700.dat",
  "1 0 0 -14 0 0 0 1 0 1 0 -1 0 0 3705.dat",
  "",
].join("\n");
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

interface SeamRow {
  readonly owner: number;
  readonly pins: string;
  readonly track: string;
}

function rows(seam: KernelSeam): ReadonlyArray<SeamRow> {
  return Array.from({ length: seam.count }, (_, k) => ({
    owner: seam.owner[k] ?? 0,
    pins: `${seam.met[k]} of ${seam.places[k]}`,
    track: `${seam.endsJoined[k]} joined, ${seam.endsMissed[k]} missed by ${seam.missAlongLdu[k]} along, ${seam.missAsideLdu[k]} aside, ${seam.missPlates[k]} plates`,
  }));
}

function pins(owner: number, pinned: string): ReadonlyArray<SeamRow> {
  return [{ owner, pins: pinned, track: "0 joined, 0 missed by 0 along, 0 aside, 0 plates" }];
}

function track(owner: number, ends: string): ReadonlyArray<SeamRow> {
  return [{ owner, pins: "0 of 0", track: ends }];
}

function at(x: number, z: number, rot = 0): LatticePose {
  return { x, z, yPlates: 0, rot };
}

it("reads the pins that meet and the track ends that join or miss across a held model's seam with each placed neighbour, on a user's modular, a user's halt module and an official pair, and builds nothing in either generation per read once its windows read steady, with the layout module loaded and inlining off", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: { layout: { bytes: await engineModuleBytes("layout") }, compiler: null, sim: null },
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  await vi.waitFor(() => expect(editor.snapshot().engine.layout.state).toBe("loaded"), {
    timeout: 60_000,
  });
  const usersFile = async (file: string, text?: string): Promise<string> => {
    const bytes =
      text === undefined
        ? new Uint8Array(await readFile(new URL(file, TEST_DATA)))
        : new TextEncoder().encode(text);
    expect(await editor.importModelFile({ name: file, bytes })).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${file} didn't import`);
    return item;
  };
  const bodyOf = async (item: string) => {
    await chosen(editor, item);
    const placeable = container
      .get(PLACEABLE_CATALOG)
      .placeables()
      .find((candidate) => candidate?.id === item);
    if (!placeable) throw new Error(`${item} isn't in the library`);
    return { item, body: editor["connectedOf"](placeable) };
  };
  const bakery = await bodyOf(await usersFile("my-bakery-modular.ldr"));
  const search = container.get(PLACEMENT_SEARCH);
  search.add(BAKERY, bakery.body, at(0, 0), bakery.item);
  const seam = new HeldSeam(container.get(CONNECTION_SOLVER), container.get(TRACK_END_FINDER));
  const held = (model: typeof bakery, pose: LatticePose, except: number | null = null) =>
    rows(seam.read(model.body.model, pose, except));
  const pastTheEdge = () =>
    Array.from({ length: EDGE_STEPS }, (_, k) =>
      held(bakery, at(-BAKERY_EDGE_LDU - k * APRON_LDU, MODULE_LDU)),
    );
  const beforeOtherModels = pastTheEdge();
  const apron = await bodyOf(await usersFile("my-apron-halt.ldr"));
  const market = await bodyOf("omr:10190-1");
  const grocer = await bodyOf("omr:10185-1");
  search.add(APRON_HALT, apron.body, at(0, APRON_ROW_Z), apron.item);
  search.add(MARKET_STREET, market.body, at(MARKET_ROW_X, 0), market.item);
  const axle = await bodyOf(await usersFile("my-axle-through-a-hole.ldr", AXLE_THROUGH_A_HOLE));
  search.add(AXLE_HOLDER, axle.body, at(-MARKET_ROW_X, 0), axle.item);
  held(grocer, at(MARKET_ROW_X + MODULE_LDU, 0, QUARTER_TURN_BACK));
  expect({ beforeOtherModels, afterOtherModels: pastTheEdge() }).toEqual({
    beforeOtherModels: [pins(BAKERY, "0 of 2"), [], [], [], [], []],
    afterOtherModels: [pins(BAKERY, "0 of 2"), [], [], [], [], []],
  });

  expect({
    bakeryBehind: held(bakery, at(0, MODULE_LDU)),
    bakeryInFront: held(bakery, at(0, -MODULE_LDU)),
    bakeryTwelveStudsAlong: held(bakery, at(TWELVE_STUDS_LDU, MODULE_LDU)),
    bakeryMovedOffItself: held(bakery, at(0, MODULE_LDU), BAKERY),
    bakeryBeside: held(bakery, at(MODULE_LDU, 0)),
    haltAgainstTheApron: held(apron, at(MODULE_LDU + APRON_LDU, APRON_ROW_Z)),
    haltOverTheApron: held(apron, at(MODULE_LDU, APRON_ROW_Z)),
    haltAStudPastTheApron: held(apron, at(MODULE_LDU + 2 * APRON_LDU, APRON_ROW_Z)),
    grocerTurnedBesideMarketStreet: held(
      grocer,
      at(MARKET_ROW_X + MODULE_LDU, 0, QUARTER_TURN_BACK),
    ),
  }).toEqual({
    bakeryBehind: pins(BAKERY, "2 of 2"),
    bakeryInFront: pins(BAKERY, "2 of 2"),
    bakeryTwelveStudsAlong: pins(BAKERY, "1 of 2"),
    bakeryMovedOffItself: [],
    bakeryBeside: [],
    haltAgainstTheApron: track(APRON_HALT, "0 joined, 1 missed by 20 along, 0 aside, 0 plates"),
    haltOverTheApron: track(APRON_HALT, "1 joined, 0 missed by 0 along, 0 aside, 0 plates"),
    haltAStudPastTheApron: track(APRON_HALT, "0 joined, 1 missed by 40 along, 0 aside, 0 plates"),
    grocerTurnedBesideMarketStreet: pins(MARKET_STREET, "2 of 2"),
  });

  let step = 0;
  const pose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  const sweepingTheSeams = (): void => {
    const along = (step % SWEEP_STEPS) * APRON_LDU;
    if (step % 2 === 0) {
      pose.x = along;
      pose.z = MODULE_LDU;
      seam.read(bakery.body.model, pose, null);
    } else {
      pose.x = MODULE_LDU + along;
      pose.z = APRON_ROW_Z;
      seam.read(apron.body.model, pose, null);
    }
    step++;
  };
  expect(
    measureSteady(sweepingTheSeams, {
      windowCalls: 200,
      warmWindows: 40,
      maxWindows: 400,
      budgetMs: 120_000,
    }),
  ).toEqual({ young: 0, old: 0 });
}, 240_000);
