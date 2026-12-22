import {
  KernelRoadWorld,
  LIVE_ROAD_VIEW,
  type LayoutKernel,
  type LiftVerdict,
  type RoadFitCounts,
  type RoadHeight,
  type RoadMeetingRows,
  type RoadCellVolumes,
  type RoadPlacement,
  type RefillTiles,
  type RoadSnaps,
  type RoadSurface,
  type StreetSide,
} from "@brr/domain";
import type { PlacedModel } from "../edit/placed-chunks.ts";
import type { Placeable } from "../edit/placeable.ts";
import type { TurnDirection } from "../edit/turn.ts";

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

export interface TopsSource {
  topBoxesOf(placeable: Placeable): Float64Array;
}

export type RoadWorldOf = () => KernelRoadWorld;

const TOP_BOX_FLOATS = 5;
const EVERY_CELL = 2 ** 31 - 1;
const FOOTPRINT_WORDS = 5;
const STEP_WORDS = 2;
const FIRST_LIFT_SLOTS = 64;

const viewDrops = new FinalizationRegistry<{
  readonly world: KernelRoadWorld;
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
    world: KernelRoadWorld,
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
    return KernelRoadWorld.verdictOf(this.codes[step * this.footprintCount + footprint] ?? 0);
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

export class KernelRoads implements TopsListener {
  private world: KernelRoadWorld | null = null;
  private bodies = new WeakMap<Placeable, number>();
  private readonly models = new Map<number, PlacedModel>();
  readonly worldOf: RoadWorldOf = () => {
    if (this.world === null)
      throw new Error("the layout module isn't loaded, so roads can't be read");
    return this.world;
  };

  constructor(private readonly tops: TopsSource) {}

  useKernel(kernel: LayoutKernel, placed: ReadonlyArray<PlacedModel>): void {
    this.world = new KernelRoadWorld(kernel);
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
    const world = this.world;
    if (world === null) return;
    const { handle, box } = model;
    world.place(model.id, this.bodyOf(world, model.placeable), handle, box);
  }

  removed(model: PlacedModel): void {
    this.models.delete(model.id);
    this.world?.unplace(model.id);
  }

  cleared(): void {
    this.models.clear();
    this.world?.unplaceAll();
  }

  private bodyOf(world: KernelRoadWorld, placeable: Placeable): number {
    const known = this.bodies.get(placeable);
    if (known !== undefined) return known;
    const key = world.newKey();
    const boxes = this.tops.topBoxesOf(placeable);
    world.body(key, boxes, boxes.length / TOP_BOX_FLOATS, placeable.road !== null);
    this.bodies.set(placeable, key);
    return key;
  }
}

export interface TopsListener {
  placed(model: PlacedModel): void;
  removed(model: PlacedModel): void;
  cleared(): void;
}
