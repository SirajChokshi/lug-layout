import {
  LAYOUT_ASK,
  LIVE_ROAD_VIEW,
  type CrossingSnap,
  type KernelPose,
  type RefillTiles,
  type RoadCall,
  type RoadCellVolumes,
  type RoadEdgeSegment,
  type RoadFitCounts,
  type RoadHeight,
  type RoadHeldColumns,
  type RoadJoinReport,
  type RoadKernelPose,
  type RoadMeetingRows,
  type RoadPlacedBox,
  type RoadPlacement,
  type RoadSnaps,
  type RoadSurface,
  type RoadTurns,
  type StreetSide,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_LINK } from "../tokens.ts";
import { LAYOUT_PENDING, type LayoutLink } from "./layout-link.ts";
import type { ILayoutRoads } from "./road-index.ts";

const ROAD_FIT = 0;
const ROAD_CLEAN_FIT = 1;
const ROAD_CLEAN_CONTACT = 2;
const FOOTPRINT_WORDS = 5;
const LIFT_FOOTPRINT_WORDS = 4;
const FIRST_LIFT_FOOTPRINTS = 16;
const STEP_WORDS = 2;
const KEY_SPAN = 2 ** 32;
const FIRST_KEY = 1;
const PLACED_TAG = -4;
const ADDED_TAG = -5;
const SIDES = ["minX", "maxX", "minZ", "maxZ"] as const;
const NO_STREET_SIDES: ReadonlyArray<StreetSide> = [];
const streetSidesOf = new WeakMap<RoadSurface, ReadonlyArray<StreetSide>>();
const STATUSES = ["joined", "open", "flush", "mismatch"] as const;
const RECENT_VIEWS = 8;

interface SharedView {
  readonly view: number;
  readonly revision: number;
  readonly carryLdu: number;
  readonly exempt: ReadonlyArray<number>;
  users: number;
}

function roadBodyRebuild(
  key: number,
  count: number,
  road: boolean,
  rebuild: () => ArrayLike<number>,
): () => RoadCall {
  return () => ({ op: "body", key, boxes: Float64Array.from(rebuild()), count, road });
}

@injectable()
export class LayoutRoadWorld implements ILayoutRoads {
  private readonly surfaces = new WeakMap<RoadSurface, number>();
  private readonly cells = new WeakMap<RoadCellVolumes, number>();
  private nextKey = FIRST_KEY;
  private nextView = LIVE_ROAD_VIEW + 1;
  private revision = 0;
  private readonly views: SharedView[] = [];
  private liftWords = new Float64Array(FIRST_LIFT_FOOTPRINTS * LIFT_FOOTPRINT_WORDS);
  private plateKeys = new Float64Array(FIRST_LIFT_FOOTPRINTS);
  private readonly placed = new Map<number, Float64Array>();
  private readonly added = new Map<number, Float64Array>();

  constructor(@inject(LAYOUT_LINK) private readonly link: LayoutLink) {}

  private call(call: RoadCall): void {
    this.link.roads(call);
  }

  private surfaceKey(surface: RoadSurface): number {
    const known = this.surfaces.get(surface);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    this.call({ op: "surface", key, surface });
    this.surfaces.set(surface, key);
    return key;
  }

  private cellsKey(volumes: RoadCellVolumes): number {
    const known = this.cells.get(volumes);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    const { count, cellX, cellZ, bottomLdu, topLdu } = volumes;
    this.call({
      op: "cells",
      key,
      volumes: {
        count,
        cellX: Int32Array.from(cellX),
        cellZ: Int32Array.from(cellZ),
        bottomLdu: Int32Array.from(bottomLdu),
        topLdu: Int32Array.from(topLdu),
      },
    });
    this.cells.set(volumes, key);
    return key;
  }

  newKey(): number {
    return this.nextKey++;
  }

  private toggle(words: Float64Array | undefined): void {
    if (!words) return;
    this.revision++;
    this.link.changeWorld(words, words.length);
  }

  body(
    key: number,
    boxes: ArrayLike<number>,
    count: number,
    road: boolean,
    rebuild?: () => ArrayLike<number>,
  ): void {
    const call: RoadCall = { op: "body", key, boxes: Float64Array.from(boxes), count, road };
    this.link.roads(call, rebuild && roadBodyRebuild(key, count, road, rebuild));
  }

  dropBody(key: number): void {
    this.call({ op: "dropBody", key });
  }

  place(id: number, body: number, pose: KernelPose, box: RoadPlacedBox): void {
    this.toggle(this.placed.get(id));
    const words = Float64Array.of(PLACED_TAG, id, body, pose.x, pose.z, pose.yPlates, pose.rot);
    this.placed.set(id, words);
    this.toggle(words);
    this.call({
      op: "place",
      id,
      body,
      pose: { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot },
      box: { minX: box.minX, maxX: box.maxX, minZ: box.minZ, maxZ: box.maxZ },
    });
  }

  unplace(id: number): boolean {
    const words = this.placed.get(id);
    this.placed.delete(id);
    this.toggle(words);
    this.call({ op: "unplace", id });
    return words !== undefined;
  }

  unplaceAll(): void {
    for (const words of this.placed.values()) this.toggle(words);
    this.placed.clear();
    this.call({ op: "unplaceAll" });
  }

  add(placement: RoadPlacement): void {
    const { id, x, z, yLdu, rot } = placement;
    const surface = this.surfaceKey(placement.surface);
    this.toggle(this.added.get(id));
    const words = Float64Array.of(ADDED_TAG, id, surface, x, z, yLdu, rot);
    this.added.set(id, words);
    this.toggle(words);
    this.call({ op: "add", id, surface, x, z, yLdu, rot });
  }

  remove(id: number): void {
    this.toggle(this.added.get(id));
    this.added.delete(id);
    this.call({ op: "remove", id });
  }

  clear(): void {
    for (const words of this.added.values()) this.toggle(words);
    this.added.clear();
    this.call({ op: "clear" });
  }

  touch(minCellX: number, minCellZ: number, maxCellX: number, maxCellZ: number): void {
    this.call({ op: "touch", minCellX, minCellZ, maxCellX, maxCellZ });
  }

  report(): RoadJoinReport {
    this.link.request();
    const answer = this.link.ask(LAYOUT_ASK.roadReport);
    const placements = answer.next();
    const joinedCells = answer.next();
    const openCells = answer.next();
    const flushCells = answer.next();
    const mismatchedCells = answer.next();
    const cellCount = answer.next();
    const placementCells = new Int32Array(cellCount);
    for (let k = 0; k < cellCount; k++) placementCells[k] = answer.next();
    const overlaps: Array<readonly [number, number]> = [];
    const overlapCount = answer.next();
    for (let k = 0; k < overlapCount; k++) overlaps.push([answer.next(), answer.next()]);
    const segmentCount = answer.next();
    const segments: RoadEdgeSegment[] = [];
    const endedSegments = new Uint8Array(segmentCount);
    for (let s = 0; s < segmentCount; s++) {
      segments.push({
        placement: answer.next(),
        side: SIDES[answer.next()] ?? "minX",
        line: answer.next(),
        from: answer.next(),
        to: answer.next(),
        topLdu: answer.next(),
        status: STATUSES[answer.next()] ?? "joined",
      });
      endedSegments[s] = answer.next();
    }
    return {
      placements,
      joinedCells,
      openCells,
      flushCells,
      mismatchedCells,
      placementCells,
      overlaps,
      segments,
      endedSegments,
    };
  }

  view(exempt: ArrayLike<number>, count: number, carryLdu: number): number {
    const shared = this.takeView(exempt, count, carryLdu) ?? this.newView(exempt, count, carryLdu);
    shared.users++;
    this.views.push(shared);
    this.retireViews();
    return shared.view;
  }

  dropView(view: number): void {
    for (const shared of this.views) if (shared.view === view) shared.users--;
    if (this.link.status.state !== "failed") this.retireViews();
  }

  private takeView(exempt: ArrayLike<number>, count: number, carryLdu: number): SharedView | null {
    for (let at = 0; at < this.views.length; at++) {
      const shared = this.views[at];
      if (shared && this.sameView(shared, exempt, count, carryLdu)) {
        this.views.splice(at, 1);
        return shared;
      }
    }
    return null;
  }

  private sameView(
    shared: SharedView,
    exempt: ArrayLike<number>,
    count: number,
    carryLdu: number,
  ): boolean {
    if (shared.revision !== this.revision || shared.carryLdu !== carryLdu) return false;
    if (shared.exempt.length !== count) return false;
    for (let k = 0; k < count; k++) if (shared.exempt[k] !== exempt[k]) return false;
    return true;
  }

  private newView(exempt: ArrayLike<number>, count: number, carryLdu: number): SharedView {
    const view = this.nextView++;
    const kept = Array.from({ length: count }, (_, k) => exempt[k] ?? 0);
    this.call({ op: "view", view, exempt: kept, carryLdu });
    return { view, revision: this.revision, carryLdu, exempt: kept, users: 0 };
  }

  private retireViews(): void {
    const recentFrom = this.views.length - RECENT_VIEWS;
    for (let at = this.views.length - 1; at >= 0; at--) {
      const shared = this.views[at];
      if (!shared || shared.users > 0) continue;
      if (at >= recentFrom && shared.revision === this.revision) continue;
      this.views.splice(at, 1);
      this.call({ op: "dropView", view: shared.view });
    }
  }

  private placementWords(view: number, placement: RoadPlacement): void {
    const words = this.link.request();
    words.push(view);
    words.push(placement.id);
    words.push(this.surfaceKey(placement.surface));
    words.push(placement.x);
    words.push(placement.z);
    words.push(placement.yLdu);
    words.push(placement.rot);
  }

  private fitAs(
    mode: number,
    view: number,
    candidate: RoadPlacement,
    into: RoadFitCounts,
  ): RoadFitCounts | null {
    this.placementWords(view, candidate);
    this.link.lastRequest().push(mode);
    const answer = this.link.ask(LAYOUT_ASK.roadFit);
    const fitted = answer.next() === 1;
    into.metCells = answer.next();
    into.equalCells = answer.next();
    into.joinedCells = answer.next();
    into.joinedRoadCells = answer.next();
    into.mismatchedCells = answer.next();
    into.overlappingCells = answer.next();
    return fitted ? into : null;
  }

  fit(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts {
    this.fitAs(ROAD_FIT, view, candidate, into);
    return into;
  }

  cleanFit(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts | null {
    return this.fitAs(ROAD_CLEAN_FIT, view, candidate, into);
  }

  cleanContact(view: number, candidate: RoadPlacement, into: RoadFitCounts): RoadFitCounts | null {
    return this.fitAs(ROAD_CLEAN_CONTACT, view, candidate, into);
  }

  overlap(view: number, held: RoadPlacement, enough: number): number {
    this.placementWords(view, held);
    this.link.lastRequest().push(enough);
    return this.link.ask(LAYOUT_ASK.roadOverlap).next();
  }

  describe(
    view: number,
    candidate: RoadPlacement,
    surroundings: boolean,
    into: RoadMeetingRows,
  ): RoadMeetingRows {
    this.placementWords(view, candidate);
    this.link.lastRequest().push(surroundings ? 1 : 0);
    const answer = this.link.ask(LAYOUT_ASK.roadDescribe);
    const rows = answer.next();
    into.rows = rows;
    for (let row = 0; row < rows; row++) {
      into.partner[row] = answer.next();
      into.continues[row] = answer.next();
      into.level[row] = answer.next();
      into.mismatched[row] = answer.next();
      into.ends[row] = answer.next();
      into.stepped[row] = answer.next();
      into.stepSixteenths[row] = answer.next();
      into.unevenSteps[row] = answer.next();
    }
    return into;
  }

  snaps(
    view: number,
    surface: RoadSurface,
    turns: RoadTurns,
    cursorX: number,
    cursorZ: number,
    height: RoadHeight,
    into: RoadSnaps,
  ): RoadSnaps {
    const words = this.link.request();
    words.push(view);
    words.push(this.surfaceKey(surface));
    words.push(turns.preferredRot);
    words.push(turns.direction);
    words.push(turns.turns);
    words.push(cursorX);
    words.push(cursorZ);
    words.push(height.fixedYLdu ?? 0);
    words.push(height.fixedYLdu === null ? 0 : 1);
    words.push(height.tablePlates);
    const answer = this.link.ask(LAYOUT_ASK.roadSnaps);
    const count = answer.next();
    into.reserve(count);
    for (let s = 0; s < count; s++) {
      into.x[s] = answer.next();
      into.z[s] = answer.next();
      into.rot[s] = answer.next();
      into.metCells[s] = answer.next();
      into.joinedCells[s] = answer.next();
      into.joinedRoadCells[s] = answer.next();
    }
    into.count = count;
    return into;
  }

  private readonly crossingSurfaces = new WeakMap<RoadSurface, RoadHeldColumns>();

  crossing(
    view: number,
    surface: RoadSurface,
    columns: RoadHeldColumns,
    cursor: RoadKernelPose,
  ): ReadonlyArray<CrossingSnap> {
    const key = this.surfaceKey(surface);
    const sent = this.crossingSurfaces.get(surface);
    if (
      sent === undefined ||
      sent.minX !== columns.minX ||
      sent.minZ !== columns.minZ ||
      sent.columns !== columns.columns ||
      sent.rows !== columns.rows ||
      sent.start !== columns.start ||
      sent.heights !== columns.heights ||
      sent.upSixteenths !== columns.upSixteenths
    ) {
      this.call({ op: "crossingColumns", surface: key, columns });
      this.crossingSurfaces.set(surface, columns);
    }
    const words = this.link.request();
    words.push(view);
    words.push(key);
    words.push(cursor.x);
    words.push(cursor.z);
    words.push(cursor.yLdu);
    words.push(cursor.rot);
    words.push(this.link.connectorVersion);
    const answer = this.link.ask(LAYOUT_ASK.roadCrossing);
    const count = answer.next();
    const snaps: CrossingSnap[] = [];
    for (let s = 0; s < count; s++) {
      snaps.push({
        x: answer.next(),
        z: answer.next(),
        yPlates: answer.next(),
        rot: answer.next(),
        trackJoins: answer.next(),
        roadCells: answer.next(),
      });
    }
    return snaps;
  }

  streetSides(surface: RoadSurface): ReadonlyArray<StreetSide> {
    const known = streetSidesOf.get(surface);
    if (known !== undefined) return known;
    const words = this.link.request();
    words.push(this.surfaceKey(surface));
    const answer = this.link.ask(LAYOUT_ASK.roadStreetSides);
    const count = answer.next();
    const sides: StreetSide[] = [];
    for (let k = 0; k < count; k++) {
      sides.push({
        outwardX: answer.next(),
        outwardZ: answer.next(),
        line: answer.next(),
        from: answer.next(),
        to: answer.next(),
        topLdu: answer.next(),
      });
    }
    const found = sides.length > 0 ? sides : NO_STREET_SIDES;
    streetSidesOf.set(surface, found);
    return found;
  }

  resting(x: number, z: number, tablePlates: number): number {
    const words = this.link.request();
    words.push(x);
    words.push(z);
    words.push(tablePlates);
    try {
      return this.link.ask(LAYOUT_ASK.roadResting).next();
    } catch (error) {
      if (error !== LAYOUT_PENDING || !this.link.held) throw error;
      this.link.restingLater(x, z, tablePlates);
      return tablePlates;
    }
  }

  lift(
    held: RoadCellVolumes,
    pose: KernelPose,
    footprints: Uint32Array,
    footprintCount: number,
    steps: Int32Array,
    stepCount: number,
    out: Uint8Array,
  ): void {
    const heldKey = this.cellsKey(held);
    const words = this.link.request();
    words.push(heldKey);
    words.pose(pose);
    words.push(footprintCount);
    const asked = footprintCount * LIFT_FOOTPRINT_WORDS;
    if (this.liftWords.length < asked) this.liftWords = new Float64Array(asked * 2);
    const lift = this.liftWords;
    for (let f = 0; f < footprintCount; f++) {
      const at = f * FOOTPRINT_WORDS;
      const to = f * LIFT_FOOTPRINT_WORDS;
      lift[to] = (footprints[at] ?? 0) + (footprints[at + 1] ?? 0) * KEY_SPAN;
      lift[to + 1] = footprints[at + 2] ?? 0;
      lift[to + 2] = footprints[at + 3] ?? 0;
      lift[to + 3] = footprints[at + 4] ?? 0;
    }
    words.copy(lift, 0, asked);
    words.push(stepCount);
    words.copy(steps, 0, stepCount * STEP_WORDS);
    this.link.rememberRoadLift();
    const answer = this.link.ask(LAYOUT_ASK.roadLift);
    const count = answer.next();
    for (let v = 0; v < count; v++) out[v] = answer.next();
  }

  refill(
    held: RoadCellVolumes,
    pose: KernelPose,
    lifted: Uint32Array,
    liftedCount: number,
    plates: ReadonlyArray<RoadCellVolumes>,
    steps: Int32Array,
    stepCount: number,
    into: RefillTiles,
  ): number {
    const heldKey = this.cellsKey(held);
    const plateCount = plates.length;
    if (this.plateKeys.length < plateCount) this.plateKeys = new Float64Array(plateCount * 2);
    const plateKeys = this.plateKeys;
    for (let p = 0; p < plateCount; p++) {
      const plate = plates[p];
      plateKeys[p] = plate ? this.cellsKey(plate) : 0;
    }
    const words = this.link.request();
    words.push(heldKey);
    words.pose(pose);
    words.push(liftedCount);
    const asked = liftedCount * LIFT_FOOTPRINT_WORDS;
    if (this.liftWords.length < asked) this.liftWords = new Float64Array(asked * 2);
    const lift = this.liftWords;
    for (let f = 0; f < liftedCount; f++) {
      const at = f * FOOTPRINT_WORDS;
      const to = f * LIFT_FOOTPRINT_WORDS;
      lift[to] = (lifted[at] ?? 0) + (lifted[at + 1] ?? 0) * KEY_SPAN;
      lift[to + 1] = lifted[at + 2] ?? 0;
      lift[to + 2] = lifted[at + 3] ?? 0;
      lift[to + 3] = lifted[at + 4] ?? 0;
    }
    words.copy(lift, 0, asked);
    words.push(plateCount);
    words.copy(plateKeys, 0, plateCount);
    words.push(stepCount);
    words.copy(steps, 0, stepCount * STEP_WORDS);
    const answer = this.link.ask(LAYOUT_ASK.roadRefill);
    const step = answer.next();
    const tiles = answer.next();
    into.reserve(tiles);
    for (let t = 0; t < tiles; t++) {
      into.plate[t] = answer.next();
      into.x[t] = answer.next();
      into.z[t] = answer.next();
      into.rot[t] = answer.next();
    }
    into.count = tiles;
    return step;
  }

  footprint(
    volumes: RoadCellVolumes,
    x: number,
    z: number,
    rot: number,
    out: Uint32Array,
    at: number,
  ): void {
    const key = this.cellsKey(volumes);
    const w = at * FOOTPRINT_WORDS;
    out[w] = key % KEY_SPAN;
    out[w + 1] = Math.floor(key / KEY_SPAN);
    out[w + 2] = x;
    out[w + 3] = z;
    out[w + 4] = rot;
  }
}
