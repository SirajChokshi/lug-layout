import type { PartShapeAsset } from "@brr/catalog";
import {
  LIVE_ROAD_VIEW,
  liftVerdictOf,
  type CrossingSnap,
  type PartInstances,
  type LiftVerdict,
  type RoadFitCounts,
  type RoadHeight,
  type RoadMeetingRows,
  type RoadCellVolumes,
  type RoadPlacement,
  type RefillTiles,
  type RoadSnaps,
  type RoadSurface,
  type RoadWorld,
  type StreetSide,
} from "@brr/domain";
import { PLATE_LDU, STUD_LDU } from "@brr/math";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import { BOX_FLOATS } from "../edit/local-box.ts";
import type { PlacedModel } from "../edit/placed-chunks.ts";
import type { Placeable } from "../edit/placeable.ts";
import type { TurnDirection } from "../edit/turn.ts";
import { isLayoutPending, LAYOUT_PENDING, type LayoutLink } from "./layout-link.ts";

export const ANY_TURN = 4;
export const HELD_TURN = 1;

export interface ProbedRoad {
  id: number;
  x: number;
  z: number;
  yLdu: number;
  rot: number;
  surface: RoadSurface;
}

export const NO_ROAD_SURFACE: RoadSurface = {
  minX: 0,
  minZ: 0,
  columns: 0,
  rows: 0,
  topSixteenths: new Int32Array(0),
  studSixteenths: new Int32Array(0),
  road: new Uint8Array(0),
  occupied: new Uint8Array(0),
};

type TopsOf = Pick<Placeable, "partBoxes" | "restDipLdu">;

export interface TopsSource {
  topBoxesOf(placeable: TopsOf): Float64Array;
}

export type RoadWorldOf = () => RoadWorld;

export interface ILayoutRoads extends RoadWorld {
  body(
    key: number,
    boxes: ArrayLike<number>,
    count: number,
    road: boolean,
    rebuild?: () => ArrayLike<number>,
  ): void;
}

function topsRebuild(tops: TopsSource, of: TopsOf): () => Float64Array {
  return () => tops.topBoxesOf(of);
}

const TOP_BOX_FLOATS = 5;
const EVERY_CELL = 2 ** 31 - 1;
const FOOTPRINT_WORDS = 5;
const STEP_WORDS = 2;
const FIRST_LIFT_SLOTS = 64;

const viewDrops = new FinalizationRegistry<{
  readonly world: RoadWorld;
  readonly view: number;
}>(({ world, view }) => world.dropView(view));

export class PlacedRoads {
  private readonly turns = { preferredRot: 0, direction: 1, turns: 1 };

  private constructor(
    private readonly worldOf: RoadWorldOf,
    readonly view: number,
  ) {}

  static live(worldOf: RoadWorldOf): PlacedRoads {
    return new PlacedRoads(worldOf, LIVE_ROAD_VIEW);
  }

  static excluding(
    world: RoadWorld,
    exempt: ArrayLike<number>,
    count: number,
    carryLdu: number,
  ): PlacedRoads {
    const view = world.view(exempt, count, carryLdu);
    const roads = new PlacedRoads(() => world, view);
    viewDrops.register(roads, { world, view });
    return roads;
  }

  fit<T extends RoadFitCounts>(probe: RoadPlacement, into: T): T {
    this.worldOf().fit(this.view, probe, into);
    return into;
  }

  describe<T extends RoadMeetingRows>(probe: RoadPlacement, into: T): T {
    this.worldOf().describe(this.view, probe, true, into);
    return into;
  }

  overlapCells(probe: RoadPlacement): number {
    return this.worldOf().overlap(this.view, probe, EVERY_CELL);
  }

  overlaps(probe: RoadPlacement): boolean {
    return this.worldOf().overlap(this.view, probe, 1) > 0;
  }

  snapsNear(
    surface: RoadSurface,
    preferredRot: number,
    direction: TurnDirection,
    height: RoadHeight,
    cursorX: number,
    cursorZ: number,
    turns: number,
    into: RoadSnaps,
  ): RoadSnaps {
    const turning = this.turns;
    turning.preferredRot = preferredRot;
    turning.direction = direction;
    turning.turns = turns;
    return this.worldOf().snaps(this.view, surface, turning, cursorX, cursorZ, height, into);
  }

  crossing(
    placeable: Placeable,
    cursor: {
      readonly x: number;
      readonly z: number;
      readonly yPlates: number;
      readonly rot: number;
    },
  ): ReadonlyArray<CrossingSnap> {
    const surface = placeable.road;
    if (surface === null) return [];
    const { cells } = placeable;
    return this.worldOf().crossing(
      this.view,
      surface,
      {
        minX: cells.cellX0 * STUD_LDU,
        minZ: cells.cellZ0 * STUD_LDU,
        columns: cells.width,
        rows: cells.depth,
        start: cells.parts.start,
        heights: cells.parts.heightBox,
        upSixteenths: cells.partsUpSixteenths ?? 0,
      },
      { x: cursor.x, z: cursor.z, yLdu: cursor.yPlates * PLATE_LDU, rot: cursor.rot },
    );
  }

  snapToEdge(
    surface: RoadSurface,
    preferredRot: number,
    direction: TurnDirection,
    height: RoadHeight,
    cursorX: number,
    cursorZ: number,
    turns: number,
    into: RoadSnaps,
  ): boolean {
    return (
      this.snapsNear(surface, preferredRot, direction, height, cursorX, cursorZ, turns, into)
        .count > 0
    );
  }
}

export class LiftVerdicts {
  private codes = new Uint8Array(FIRST_LIFT_SLOTS);
  private footprints = new Uint32Array(FIRST_LIFT_SLOTS * FOOTPRINT_WORDS);
  private steps = new Int32Array(FIRST_LIFT_SLOTS * STEP_WORDS);
  private footprintCount = 0;
  private stepCount = 0;
  private readonly pose = { x: 0, z: 0, yPlates: 0, rot: 0 };

  constructor(private readonly worldOf: RoadWorldOf) {}

  begin(): void {
    this.footprintCount = 0;
    this.stepCount = 0;
  }

  footprint(volumes: RoadCellVolumes, x: number, z: number, rot: number): number {
    const at = this.footprintCount++;
    if (this.footprints.length < this.footprintCount * FOOTPRINT_WORDS) {
      const grown = new Uint32Array(2 * this.footprintCount * FOOTPRINT_WORDS);
      grown.set(this.footprints);
      this.footprints = grown;
    }
    this.worldOf().footprint(volumes, x, z, rot, this.footprints, at);
    return at;
  }

  step(dx: number, dz: number): number {
    const at = this.stepCount++;
    if (this.steps.length < this.stepCount * STEP_WORDS) {
      const grown = new Int32Array(2 * this.stepCount * STEP_WORDS);
      grown.set(this.steps);
      this.steps = grown;
    }
    this.steps[at * STEP_WORDS] = dx;
    this.steps[at * STEP_WORDS + 1] = dz;
    return at;
  }

  judge(held: RoadCellVolumes, x: number, z: number, rot: number): void {
    const verdicts = this.footprintCount * this.stepCount;
    if (this.codes.length < verdicts) this.codes = new Uint8Array(2 * verdicts);
    const pose = this.pose;
    pose.x = x;
    pose.z = z;
    pose.rot = rot;
    this.worldOf().lift(
      held,
      pose,
      this.footprints,
      this.footprintCount,
      this.steps,
      this.stepCount,
      this.codes,
    );
  }

  verdict(footprint: number, step: number): LiftVerdict {
    return liftVerdictOf(this.codes[step * this.footprintCount + footprint] ?? 0);
  }

  refill(
    held: RoadCellVolumes,
    x: number,
    z: number,
    rot: number,
    plates: ReadonlyArray<RoadCellVolumes>,
    into: RefillTiles,
  ): number {
    const pose = this.pose;
    pose.x = x;
    pose.z = z;
    pose.rot = rot;
    return this.worldOf().refill(
      held,
      pose,
      this.footprints,
      this.footprintCount,
      plates,
      this.steps,
      this.stepCount,
      into,
    );
  }
}

const NO_STREET_SIDES: ReadonlyArray<StreetSide> = [];

export class RoadIndex implements TopsListener {
  private world: ILayoutRoads | null = null;
  private bodies = new WeakMap<Placeable, number>();
  private readonly models = new Map<number, PlacedModel>();
  private readonly owed = new Set<number>();
  readonly worldOf: RoadWorldOf = () => {
    if (this.world === null)
      throw new Error("the layout module isn't loaded, so roads can't be read");
    if (this.owed.size > 0) {
      this.finishOwed();
      if (this.owed.size > 0) throw LAYOUT_PENDING;
    }
    return this.world;
  };

  constructor(private readonly tops: TopsSource) {}

  useWorld(world: ILayoutRoads, placed: ReadonlyArray<PlacedModel>): void {
    this.world = world;
    this.bodies = new WeakMap();
    this.cleared();
    for (const model of placed) this.placed(model);
  }

  streetSides(road: RoadSurface | null): ReadonlyArray<StreetSide> {
    return road === null ? NO_STREET_SIDES : this.worldOf().streetSides(road);
  }

  modelOf(id: number): PlacedModel | undefined {
    return this.models.get(id);
  }

  resting(x: number, z: number, tablePlates: number): number {
    return this.worldOf().resting(x, z, tablePlates);
  }

  placed(model: PlacedModel): void {
    this.models.set(model.id, model);
    this.send(model.id);
  }

  removed(model: PlacedModel): void {
    this.models.delete(model.id);
    this.send(model.id);
  }

  get hasOwed(): boolean {
    return this.owed.size > 0;
  }

  finishOwed(): void {
    for (const id of this.owed) {
      this.send(id);
    }
  }

  private send(id: number): void {
    const world = this.world;
    if (world === null) {
      this.owed.delete(id);
      return;
    }
    try {
      const model = this.models.get(id);
      if (model) {
        const { handle, box } = model;
        world.place(model.id, this.bodyOf(world, model.placeable), handle, box);
      } else {
        world.unplace(id);
      }
      this.owed.delete(id);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.owed.add(id);
    }
  }

  cleared(): void {
    this.models.clear();
    this.owed.clear();
    this.world?.unplaceAll();
  }

  private bodyOf(world: ILayoutRoads, placeable: Placeable): number {
    const known = this.bodies.get(placeable);
    if (known !== undefined) return known;
    const key = world.newKey();
    const boxes = this.tops.topBoxesOf(placeable);
    world.body(
      key,
      boxes,
      boxes.length / TOP_BOX_FLOATS,
      placeable.road !== null,
      topsRebuild(this.tops, { partBoxes: placeable.partBoxes, restDipLdu: placeable.restDipLdu }),
    );
    this.bodies.set(placeable, key);
    return key;
  }
}

export interface SurfaceGrid {
  readonly cellX0: number;
  readonly cellZ0: number;
  readonly width: number;
  readonly depth: number;
}

const GRID_FLOATS = 4;
const INSTANCE_FLOATS = INSTANCE_MATRIX_FLOATS + 5;
const HEADER_WORDS = 2;
const PART_WORDS = 7;
const BOX_MAX_Y = 4;
const BOX_Y = 1;
const CELL_NONE = 0;
const CELL_FLAT = 1;
const CELL_POCKET = 2;

const PART_BOX_FLOATS = 5;

export type RoadSurfaces = Pick<LayoutLink, "roadsParts">;

function cellCode(code: string | undefined): number {
  if (code === "f") return CELL_FLAT;
  if (code === "p") return CELL_POCKET;
  return CELL_NONE;
}

export function roadSurfaceOf(
  roads: RoadSurfaces,
  instances: PartInstances,
  partBoxes: Float32Array,
  grid: SurfaceGrid,
  parts: ReadonlyArray<PartShapeAsset>,
): ReturnType<RoadSurfaces["roadsParts"]> {
  const count = instances.count;
  const staged = new Map<number, number>();
  const used: Array<PartShapeAsset | undefined> = [];
  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const index = instances.partIndex[i] ?? 0;
    let at = staged.get(index);
    if (at === undefined) {
      at = used.length;
      used.push(parts[index]);
      staged.set(index, at);
    }
    indices[i] = at;
  }
  let floatCount = GRID_FLOATS + count * INSTANCE_FLOATS;
  let wordCount = HEADER_WORDS + count + used.length * PART_WORDS;
  for (const part of used) {
    floatCount += PART_BOX_FLOATS;
    if (!part) continue;
    floatCount += (part.studMatrices.length / INSTANCE_MATRIX_FLOATS) * INSTANCE_MATRIX_FLOATS;
    const surface = part.topSurface;
    if (surface) wordCount += surface.size[0] * surface.size[1];
  }
  const minX = grid.cellX0 * STUD_LDU;
  const minZ = grid.cellZ0 * STUD_LDU;
  const floats = new Float64Array(floatCount);
  const words = new Uint32Array(wordCount);
  floats.set([minX, minZ, grid.width, grid.depth]);
  words[0] = count;
  words[1] = used.length;
  words.set(indices, HEADER_WORDS);
  for (let i = 0; i < count; i++) {
    const f = GRID_FLOATS + i * INSTANCE_FLOATS;
    for (let k = 0; k < INSTANCE_MATRIX_FLOATS; k++)
      floats[f + k] = instances.matrices[i * INSTANCE_MATRIX_FLOATS + k] ?? 0;
    const b = i * BOX_FLOATS;
    const box = f + INSTANCE_MATRIX_FLOATS;
    floats[box] = partBoxes[b] ?? 0;
    floats[box + 1] = partBoxes[b + 2] ?? 0;
    floats[box + 2] = partBoxes[b + 3] ?? 0;
    floats[box + 3] = partBoxes[b + 5] ?? 0;
    floats[box + 4] = partBoxes[BOX_MAX_Y + b] ?? 0;
  }
  let f = GRID_FLOATS + count * INSTANCE_FLOATS;
  let code = HEADER_WORDS + count + used.length * PART_WORDS;
  for (let p = 0; p < used.length; p++) {
    const part = used[p];
    const w = HEADER_WORDS + count + p * PART_WORDS;
    if (!part) {
      f += PART_BOX_FLOATS;
      continue;
    }
    const surface = part.topSurface;
    if (surface) {
      const [columns, rows] = surface.size;
      words[w] = 1;
      words[w + 1] = surface.top;
      words[w + 2] = surface.origin[0];
      words[w + 3] = surface.origin[1];
      words[w + 4] = columns;
      words[w + 5] = rows;
      for (let row = 0; row < rows; row++) {
        const line = surface.cells[row];
        for (let column = 0; column < columns; column++) words[code++] = cellCode(line?.[column]);
      }
    }
    const studs = part.studMatrices;
    words[w + 6] = studs.length / INSTANCE_MATRIX_FLOATS;
    for (let k = 0; k < studs.length; k++) floats[f + k] = studs[k] ?? 0;
    f += studs.length;
    const [min, max] = [part.boundsMin, part.boundsMax];
    floats.set([min[0], min[2], max[0], max[2], max[BOX_Y]], f);
    f += PART_BOX_FLOATS;
  }
  return roads.roadsParts({
    minX,
    minZ,
    columns: grid.width,
    rows: grid.depth,
    floats,
    words,
  });
}

export interface TopsListener {
  placed(model: PlacedModel): void;
  removed(model: PlacedModel): void;
  cleared(): void;
}
