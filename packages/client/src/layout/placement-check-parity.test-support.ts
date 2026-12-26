import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import type { LatticePose } from "@brr/domain";
import { Container } from "inversify";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Placeable } from "../edit/placeable.ts";
import { mainThreadModules } from "../client.module.ts";
import { FrozenTechnic } from "../connect/frozen-technic.ts";
import { partBoxes } from "../connect/part-boxes.ts";
import { FrozenVolumes } from "../connect/placeable-volumes.ts";
import {
  placementChoice,
  type IPlacementSearch,
  type PlacementBody,
  type PlacementChoice,
} from "../connect/placement-search.ts";
import { StudSolids } from "../connect/stud-solids.ts";
import { builtBundleFetcher, fixtureBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { PLAIN_NUMBER } from "../edit/numbered-name.ts";
import {
  declareOutsideParts,
  InThreadModelImporter,
} from "../import/in-thread-importer.test-support.ts";
import {
  CONNECTOR_TABLES,
  HOLE_PINS,
  LAYOUT_KERNEL_LOADER,
  MODEL_IMPORTER,
  PLACEABLE_CATALOG,
  PLACEMENT_SEARCH,
  TRACK_WORLD,
} from "../tokens.ts";
import { flushBeside, type Neighbour } from "./flush-oracle.test-support.ts";
import { installTestLayoutKernel } from "./layout-module.test-support.ts";

export const TABLE_Y_PLATES = 0;
const TURNS = 4;
const USER_FILES = new URL("../../../test-fixtures/user-files/", import.meta.url);
const STEPS = [-40, -30, -20, -10, 0, 10, 20, 30, 40];
const LOWEST_LEVEL = -1;
const LEVELS = 7;
const SEARCH_CELLS = 2;
const SEARCH_PLATES = 2;

export interface CheckSite {
  readonly held: string;
  readonly body: PlacementBody;
  readonly pose: LatticePose;
  readonly withheld: ReadonlyArray<number>;
}

export type SiteProbe = (search: IPlacementSearch, site: CheckSite) => unknown;

export interface CheckAnswers {
  readonly checks: ReadonlyArray<unknown>;
  readonly searches: ReadonlyArray<unknown>;
  readonly overlaps: ReadonlyArray<unknown>;
  readonly probed: ReadonlyArray<unknown>;
  readonly flush: ReadonlyArray<boolean>;
}

interface Piece {
  readonly body: PlacementBody;
  readonly item: string;
}

interface Placed {
  readonly piece: string;
  readonly pose: LatticePose;
}

interface Scene {
  readonly name: string;
  readonly fetcher: IAssetFetcher;
  readonly imports: ReadonlyArray<
    readonly [name: string, file: string | ReadonlyArray<string>, outside?: ReadonlyArray<string>]
  >;
  readonly items: ReadonlyArray<readonly [name: string, item: string]>;
  readonly placed: ReadonlyArray<Placed>;
  readonly held: ReadonlyArray<string>;
  readonly fixed: ReadonlyArray<readonly [held: string, pose: LatticePose]>;
  readonly fixedSearches: ReadonlyArray<readonly [held: string, pose: LatticePose]>;
  readonly checksPerHeld: number;
  readonly searchesPerHeld: number;
  readonly seed: number;
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function choose<T>(random: () => number, from: ReadonlyArray<T>): T {
  const chosen = from[Math.floor(random() * from.length)];
  if (chosen === undefined) throw new Error("chose from nothing");
  return chosen;
}

function at(x: number, z: number, yPlates = 0, rot = 0): LatticePose {
  return { x, z, yPlates, rot };
}

export function answer(choice: PlacementChoice): ReadonlyArray<unknown> {
  const { overlap } = choice;
  return [
    choice.accepted,
    choice.x,
    choice.z,
    choice.yPlates,
    choice.rot,
    choice.votes,
    choice.walked,
    choice.footing,
    choice.footedBy,
    overlap.owner,
    overlap.instance,
    overlap.bottomLdu,
    overlap.topLdu,
    overlap.cellX,
    overlap.cellZ,
    overlap.candidateInstance,
    overlap.candidateBottomLdu,
    overlap.candidateTopLdu,
  ];
}

const OFFICIAL_SCENE: Scene = {
  name: "the naming test's official world",
  fetcher: fixtureBundleFetcher(),
  imports: [],
  items: [
    ["brick", "generated:brick-2x4"],
    ["jumper", "generated:jumper"],
  ],
  placed: [
    { piece: "jumper", pose: at(200, 0) },
    { piece: "jumper", pose: at(200, 0, 0, 1) },
    { piece: "brick", pose: at(400, 0) },
    { piece: "custom brick", pose: at(400, 0) },
    { piece: "brick", pose: at(600, 0) },
    { piece: "brick", pose: at(600, 0, 3) },
    { piece: "jumper", pose: at(780, 0, 1) },
    { piece: "jumper", pose: at(820, 20) },
    { piece: "brick", pose: at(1000, 0) },
    { piece: "jumper", pose: at(980, 0, 3) },
    { piece: "jumper", pose: at(1020, 0, 3) },
    { piece: "jumper", pose: at(980, 20, 3) },
    { piece: "jumper", pose: at(1020, 20, 3) },
    { piece: "brick", pose: at(1200, 0) },
    { piece: "brick", pose: at(1200, 0, 3) },
    { piece: "custom brick", pose: at(1400, 0) },
  ],
  held: ["brick", "jumper", "custom brick"],
  fixed: [
    ["brick", at(200, 0, 1)],
    ["brick", at(400, 0, 3)],
    ["brick", at(600, 0, 1)],
    ["brick", at(800, 0)],
    ["brick", at(1400, 0, 1)],
    ["brick", at(1200, 0, 1)],
    ["brick", at(990, 10, 6)],
    ["jumper", at(1010, 0, 6)],
    ["brick", at(1210, 10, 6)],
  ],
  fixedSearches: [],
  checksPerHeld: 100,
  searchesPerHeld: 10,
  seed: 1,
};

const TECHNIC_BRICK = ["1 0 0 -24 0 0 0 1 0 1 0 -1 0 0 3700.dat"];
const PIN_OVER_PLATE = [
  "1 0 0 -24 0 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 10 -14 0 1 0 0 0 1 0 0 0 1 2780.dat",
  "1 1 20 -8 10 1 0 0 0 1 0 0 0 1 3024.dat",
];
const LONE_PLATE = ["1 1 0 -8 0 1 0 0 0 1 0 0 0 1 3024.dat"];
const SIDING = [
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 4 180 -8 88 1 0 0 0 1 0 0 0 1 3024.dat",
  "1 4 -190 -24 50 1 0 0 0 1 0 0 0 1 3004.dat",
];
const BRICK_ON_A_PLATE = [
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3034.dat",
];

const RAISED_ROAD = at(6000, 2000, 3);
const SURFACE_STRIDE = 60;
const SURFACE_REACH = 360;
const SURFACE_ROWS = [-200, -100, 0, 100, 200];

function acrossTheRaisedRoad(held: string): Array<readonly [string, LatticePose]> {
  const sites: Array<readonly [string, LatticePose]> = [];
  for (const dz of SURFACE_ROWS) {
    for (let dx = -SURFACE_REACH; dx <= SURFACE_REACH; dx += SURFACE_STRIDE) {
      sites.push([held, at(RAISED_ROAD.x + dx, RAISED_ROAD.z + dz, RAISED_ROAD.yPlates)]);
    }
  }
  return sites;
}

const EDGE_FROM = 240;
const EDGE_TO = 420;
const EDGE_STRIDE = 20;

function overTheRaisedRoadsEdges(held: string): Array<readonly [string, LatticePose]> {
  const sites: Array<readonly [string, LatticePose]> = [];
  for (let out = EDGE_FROM; out <= EDGE_TO; out += EDGE_STRIDE) {
    for (let rot = 0; rot < 2; rot++) {
      const { x, z, yPlates } = RAISED_ROAD;
      sites.push([held, at(x + out, z, yPlates, rot)], [held, at(x, z - out, yPlates, rot)]);
    }
  }
  return sites;
}

const FLOATING_TECHNIC = at(12000, 0, 3);
const TABLED_TECHNIC = at(12000, 400);
const BRIDGE_STEPS = [-40, -20, 0, 20, 40];
const BRIDGE_ROWS = [-20, 0, 20];

function besideTheTechnicBricks(held: string): Array<readonly [string, LatticePose]> {
  const sites: Array<readonly [string, LatticePose]> = [];
  for (const base of [FLOATING_TECHNIC, TABLED_TECHNIC]) {
    for (let rot = 0; rot < TURNS; rot++) {
      for (const dz of BRIDGE_ROWS) {
        for (const dx of BRIDGE_STEPS) {
          sites.push([held, at(base.x + dx, base.z + dz, base.yPlates, rot)]);
        }
      }
    }
  }
  return sites;
}

const TECHNIC_AND_ROAD_SCENE: Scene = {
  name: "Technic pins, road plates and users' files",
  fetcher: builtBundleFetcher(),
  imports: [
    ["technic brick", TECHNIC_BRICK],
    ["pin over plate", PIN_OVER_PLATE],
    ["pin over plate twin", PIN_OVER_PLATE],
    ["lone plate", LONE_PLATE],
    ["brick on a plate", BRICK_ON_A_PLATE],
    ["steering pins", "my-steering-pins.ldr", ["ldraw:32069", "ldraw:69636"]],
    ["road layout", "my-road-layout.ldr"],
    ["siding", SIDING],
  ],
  items: [
    ["road straight", "ldraw:44336p04@72"],
    ["road curve", "ldraw:44342p02@72"],
    ["green baseplate", "ldraw:3811@2"],
  ],
  placed: [
    { piece: "pin over plate", pose: at(0, 0) },
    { piece: "pin over plate", pose: at(200, 0) },
    { piece: "lone plate", pose: at(220, 20) },
    { piece: "pin over plate", pose: at(400, 0) },
    { piece: "pin over plate twin", pose: at(400, 0) },
    { piece: "steering pins", pose: at(800, 400) },
    { piece: "brick on a plate", pose: at(1000, 0) },
    { piece: "road straight", pose: at(2000, 0) },
    { piece: "road straight", pose: at(2640, 0) },
    { piece: "road curve", pose: at(3280, 0) },
    { piece: "green baseplate", pose: at(2000, 640) },
    { piece: "road layout", pose: at(5000, 0) },
    { piece: "siding", pose: at(8000, 0) },
    { piece: "siding", pose: at(8320, 0) },
    { piece: "road straight", pose: RAISED_ROAD },
    { piece: "technic brick", pose: FLOATING_TECHNIC },
    { piece: "technic brick", pose: TABLED_TECHNIC },
  ],
  held: [
    "technic brick",
    "pin over plate",
    "lone plate",
    "brick on a plate",
    "steering pins",
    "road straight",
    "road layout",
    "siding",
  ],
  fixed: [
    ["technic brick", at(20, 0)],
    ["technic brick", at(220, 0)],
    ["technic brick", at(420, 0)],
    ["technic brick", at(20, 0, 0, 2)],
    ["lone plate", at(10, 10, 3)],
    ["brick on a plate", at(1010, 10, 4)],
    ["siding", at(8320, 0)],
    ["siding", at(8640, 0)],
    ["road straight", at(2640, 640)],
    ...acrossTheRaisedRoad("lone plate"),
    ...acrossTheRaisedRoad("brick on a plate"),
    ...acrossTheRaisedRoad("technic brick"),
    ...overTheRaisedRoadsEdges("brick on a plate"),
    ...overTheRaisedRoadsEdges("steering pins"),
    ...besideTheTechnicBricks("technic brick"),
  ],
  fixedSearches: [
    ["technic brick", at(FLOATING_TECHNIC.x + 20, FLOATING_TECHNIC.z, FLOATING_TECHNIC.yPlates)],
    ["technic brick", at(FLOATING_TECHNIC.x - 40, FLOATING_TECHNIC.z, FLOATING_TECHNIC.yPlates, 2)],
    ["technic brick", at(TABLED_TECHNIC.x + 20, TABLED_TECHNIC.z, TABLED_TECHNIC.yPlates)],
    ["technic brick", at(TABLED_TECHNIC.x - 40, TABLED_TECHNIC.z, TABLED_TECHNIC.yPlates, 2)],
  ],
  checksPerHeld: 60,
  searchesPerHeld: 6,
  seed: 2,
};

export const PARITY_SCENES: ReadonlyArray<Scene> = [OFFICIAL_SCENE, TECHNIC_AND_ROAD_SCENE];
export { TECHNIC_AND_ROAD_SCENE };

async function userFile(file: string | ReadonlyArray<string>, name: string): Promise<Uint8Array> {
  if (typeof file === "string") return new Uint8Array(await readFile(new URL(file, USER_FILES)));
  const text = [`0 my-${name}.ldr`, `0 Name: my-${name}.ldr`, "0 Author: lug-layout tests"];
  return new TextEncoder().encode([...text, ...file, ""].join("\n"));
}

export interface SceneOptions {
  readonly trackWorld: boolean;
}

const WITHOUT_TRACK_WORLD: SceneOptions = { trackWorld: false };
const NO_PLACED_MODELS = { models: () => [], version: 0 };

async function sceneContainer(scene: Scene, options: SceneOptions): Promise<Container> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(scene.fetcher);
  const loader = container.get(PART_BUNDLE_LOADER);
  const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
  container.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
  await installTestLayoutKernel(container);
  const index = await loader.loadIndex("standard");
  await container.get(PLACEABLE_CATALOG).start(index);
  if (options.trackWorld) container.get(TRACK_WORLD).start(index, NO_PLACED_MODELS);
  await container.get(HOLE_PINS).start();
  return container;
}

async function bodyOf(container: Container, placeable: Placeable): Promise<PlacementBody> {
  const catalog = container.get(PLACEABLE_CATALOG);
  const { tables, table } = await container.get(CONNECTOR_TABLES).load(placeable);
  const parts = catalog.parts();
  const kernel = await container.get(LAYOUT_KERNEL_LOADER).load();
  const boxes = partBoxes(placeable.partBoxes, kernel);
  const track = container.get(TRACK_WORLD).modelTrack(placeable);
  const model = container
    .get(PLACEMENT_SEARCH)
    .model(
      tables,
      placeable.partTransforms,
      track?.openEnds ?? [],
      track?.modelPieces ?? [],
      table,
    );
  return {
    model,
    volumes: FrozenVolumes.ofPlaceable(
      {
        ...placeable,
        cells: {
          ...placeable.cells,
          parts: {
            start: placeable.cells.parts.start,
            instance: placeable.cells.parts.instance,
            cellBox: placeable.cells.parts.cellBox,
            heightBox: placeable.cells.parts.heightBox,
          },
        },
      },
      kernel,
    ),
    boxes,
    technic: FrozenTechnic.ofParts(
      parts.map((part) => part.technic),
      placeable.partTransforms,
      boxes,
    ),
    studs: StudSolids.of({
      kernel: kernel,
      instances: placeable.partTransforms,
      parts,
      tables,
      primitiveBoxes: catalog.studPrimitiveBoxes(),
      model,
    }),
  };
}

async function piecesOf(container: Container, scene: Scene): Promise<Map<string, Piece>> {
  const catalog = container.get(PLACEABLE_CATALOG);
  const pieces = new Map<string, Piece>();
  const loadItem = async (name: string, item: string): Promise<void> => {
    const refId = catalog.itemRefId(item);
    if (refId === null) throw new Error(`no item ${item} for ${name} in ${scene.name}`);
    const placeable = await catalog.load(refId);
    pieces.set(name, { item, body: await bodyOf(container, placeable) });
  };
  for (const [name, item] of scene.items) await loadItem(name, item);
  for (const [name, file, outside] of scene.imports) {
    const bytes = await userFile(file, name.replaceAll(" ", "-"));
    const fileName = typeof file === "string" ? file : `my-${name.replaceAll(" ", "-")}.ldr`;
    if (outside) declareOutsideParts(fileName, outside);
    const outcome = await catalog.addImported({
      name: fileName,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      number: PLAIN_NUMBER,
    });
    if (outcome.kind === "checking") await outcome.checked;
    else if (outcome.kind !== "placeable") throw new Error(`${name} wasn't imported`);
    await loadItem(name, outcome.item.id);
  }
  const brick = pieces.get("brick");
  if (brick) pieces.set("custom brick", { ...brick, item: "custom:b" });
  return pieces;
}

function pieceOf(pieces: ReadonlyMap<string, Piece>, name: string): Piece {
  const piece = pieces.get(name);
  if (!piece) throw new Error(`no piece ${name}`);
  return piece;
}

function sitesOf(
  scene: Scene,
  pieces: ReadonlyMap<string, Piece>,
  random: () => number,
  ids: ReadonlyArray<number>,
): CheckSite[] {
  const sites: CheckSite[] = scene.fixed.map(([held, pose]) => ({
    held,
    body: pieceOf(pieces, held).body,
    pose,
    withheld: [],
  }));
  for (const held of scene.held) {
    const { body } = pieceOf(pieces, held);
    for (let k = 0; k < scene.checksPerHeld; k++) {
      const anchor = choose(random, scene.placed).pose;
      const pose = at(
        anchor.x + choose(random, STEPS),
        anchor.z + choose(random, STEPS),
        LOWEST_LEVEL + Math.floor(random() * LEVELS),
        Math.floor(random() * TURNS),
      );
      const withheld = random() < 0.15 ? [choose(random, ids)] : [];
      sites.push({ held, body, pose, withheld });
    }
  }
  return sites;
}

export function atSite<T>(search: IPlacementSearch, site: CheckSite, run: () => T): T {
  return site.withheld.length === 0 ? run() : search.withdrawn(new Set(site.withheld), run);
}

function checkAt(search: IPlacementSearch, site: CheckSite, choice: PlacementChoice): void {
  atSite(search, site, () => search.check(site.body, site.pose, TABLE_Y_PLATES, choice));
}

export interface PlacedScene {
  readonly search: IPlacementSearch;
  readonly ids: ReadonlyArray<number>;
  readonly pieces: ReadonlyMap<string, Piece>;
}

export async function placedScene(
  scene: Scene,
  options: SceneOptions = WITHOUT_TRACK_WORLD,
): Promise<PlacedScene> {
  const container = await sceneContainer(scene, options);
  const pieces = await piecesOf(container, scene);
  const search = container.get(PLACEMENT_SEARCH);
  const ids = scene.placed.map((_, k) => 1 + k);
  scene.placed.forEach(({ piece, pose }, k) => {
    const { body, item } = pieceOf(pieces, piece);
    search.add(ids[k] ?? 0, body, pose, item);
  });
  return { search, ids, pieces };
}

export function neighboursOf(
  scene: Scene,
  placed: PlacedScene,
  absent: ReadonlyArray<number | null>,
): Neighbour[] {
  return scene.placed.flatMap(({ piece, pose }, k) =>
    absent.includes(placed.ids[k] ?? 0) ? [] : [{ body: pieceOf(placed.pieces, piece).body, pose }],
  );
}

export function bodyNamed(scene: PlacedScene, name: string): PlacementBody {
  return pieceOf(scene.pieces, name).body;
}

async function sceneAnswers(scene: Scene, probe: SiteProbe | null): Promise<CheckAnswers> {
  const placed = await placedScene(scene);
  const { search, ids, pieces } = placed;
  const random = seeded(scene.seed);
  const choice = placementChoice();
  const checks: unknown[] = [];
  const probed: unknown[] = [];
  for (const site of sitesOf(scene, pieces, random, ids)) {
    checkAt(search, site, choice);
    checks.push([site.held, site.pose, site.withheld, answer(choice)]);
    if (probe) probed.push(probe(search, site));
  }
  const searches: unknown[] = [];
  const flush: boolean[] = [];
  const settledFlush = (held: string, found: PlacementChoice, moving: number | null) =>
    flushBeside(
      pieceOf(pieces, held).body,
      { x: found.x, z: found.z, yPlates: found.yPlates, rot: found.rot },
      neighboursOf(scene, placed, [moving]),
    );
  for (const [held, pose] of scene.fixedSearches) {
    const window = {
      ...pose,
      cells: SEARCH_CELLS,
      plates: SEARCH_PLATES,
      turns: TURNS,
      radiusLdu: SEARCH_CELLS * 20,
      firstTurn: 0,
    };
    const found = placementChoice();
    search.search(pieceOf(pieces, held).body, window, TABLE_Y_PLATES, null, found);
    searches.push([held, window, null, answer(found)]);
    flush.push(settledFlush(held, found, null));
  }
  for (const held of scene.held) {
    const { body } = pieceOf(pieces, held);
    for (let k = 0; k < scene.searchesPerHeld; k++) {
      const anchor = choose(random, scene.placed).pose;
      const window = {
        x: anchor.x + choose(random, STEPS),
        z: anchor.z + choose(random, STEPS),
        yPlates: Math.floor(random() * LEVELS),
        rot: Math.floor(random() * TURNS),
        cells: SEARCH_CELLS,
        plates: SEARCH_PLATES,
        turns: random() < 0.5 ? 1 : TURNS,
        radiusLdu: SEARCH_CELLS * 20,
        firstTurn: 0,
      };
      const moving = random() < 0.2 ? choose(random, ids) : null;
      const found = placementChoice();
      const run = () => search.search(body, window, TABLE_Y_PLATES, moving, found);
      if (moving === null) run();
      else search.withdrawn(new Set([moving]), run);
      searches.push([held, window, moving, answer(found)]);
      flush.push(settledFlush(held, found, moving));
    }
  }
  const overlaps = ids.map((id) => [id, search.overlapOf(id)]);
  return { checks, searches, overlaps, probed, flush };
}

export async function checkAnswers(probe: SiteProbe | null = null): Promise<CheckAnswers[]> {
  const answers: CheckAnswers[] = [];
  for (const scene of PARITY_SCENES) answers.push(await sceneAnswers(scene, probe));
  return answers;
}

export function answersText(answers: ReadonlyArray<CheckAnswers>): string {
  return JSON.stringify(
    answers.map(({ checks, searches, overlaps }) => ({ checks, searches, overlaps })),
    null,
    1,
  );
}
