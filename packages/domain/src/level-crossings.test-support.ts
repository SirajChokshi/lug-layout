import { readFileSync } from "node:fs";
import { pose16, zeta16, type Pose16 } from "@brr/math";
import {
  BundleIndex,
  LevelCrossingFacts,
  PartShape,
  TrackCatalog,
  type PlanOutline,
  type PlanPoint,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { expect } from "vitest";
import crossingJson from "../../../docs/verified-facts/level-crossing.json" with { type: "json" };
import catalogJson from "../../../docs/verified-facts/track-catalog.json" with { type: "json" };
import {
  LevelCrossings,
  levelCrossings,
  type CrossingTrack,
  type RampPart,
} from "./level-crossings.ts";
import { PlacedOutline } from "./plan/placed-outline.ts";
import { NO_STUD, type RoadPlacement } from "./road-joins.ts";
import { pick, seeded } from "./random.test-support.ts";

const STANDARD_BUNDLE = new URL(
  "../../../tools/asset-pipeline/dist/bundle/standard/",
  import.meta.url,
);

function bundleFile(file: string): unknown {
  return JSON.parse(readFileSync(new URL(file, STANDARD_BUNDLE), "utf8"));
}

const facts = decodedOrThrow(decode(LevelCrossingFacts, crossingJson), "level-crossing.json");
export const catalog = decodedOrThrow(decode(TrackCatalog, catalogJson), "track-catalog.json");
const bundle = decodedOrThrow(decode(BundleIndex, bundleFile("manifest.json")), "manifest.json");

export const STUD = 20;
const SIXTEENTHS = 16;
export const PLATE_STUDS = 32;
export const ALONG_Z = 4;
export const SLEEPER_END = 80;

function outlineOf(part: string): PlanOutline {
  const entry = bundle.catalogParts.find((catalogPart) => catalogPart.id === part);
  if (!entry) throw new Error(`no catalog part ${part} in the bundle`);
  const { outline } = decodedOrThrow(
    decode(PartShape, bundleFile(entry.shape.file)),
    entry.shape.file,
  );
  if (!outline) throw new Error(`no plan outline for ${part}`);
  return outline;
}

export function trackShapeOutline(pieceId: string): PlanOutline {
  const shape = bundle.trackShapes.find((entry) => entry.piece === pieceId);
  if (!shape) throw new Error(`no track shape for ${pieceId} in the bundle`);
  return shape.outline;
}

export function rampPart(part: string): RampPart {
  const ramp = facts.ramps.find((entry) => entry.part === part);
  if (!ramp) throw new Error(`${part} is not a ramp in level-crossing.json`);
  return { facts: ramp, outline: outlineOf(part) };
}

export function railTop(system: string): number {
  const found = facts.systems.find((entry) => entry.system === system);
  if (!found) throw new Error(`no rail top for ${system}`);
  return found.railTopLdu;
}

type CatalogPiece = (typeof catalog.pieces)[number];
const placedPieces = new Map<string, PlacedOutline>();

function placedPiece(piece: CatalogPiece, pose: Pose16): PlacedOutline {
  const key = `${piece.id}|${pose.heading}|${pose.position.join(",")}`;
  let outline = placedPieces.get(key);
  if (!outline) {
    outline = PlacedOutline.ofTrackPiece(trackShapeOutline(piece.id), pose);
    placedPieces.set(key, outline);
  }
  return outline;
}

export function track(pieceId: string, pose: Pose16, bedLdu = 0): CrossingTrack {
  const piece = catalog.pieces.find((entry) => entry.id === pieceId);
  if (!piece) throw new Error(`no catalog piece ${pieceId}`);
  return {
    outline: placedPiece(piece, pose),
    bedLdu,
    railTopLdu: railTop(piece.system),
  };
}

export function at(xStuds: number, zStuds: number, heading: number): Pose16 {
  return pose16(zeta16([BigInt(xStuds), 0n, 0n, 0n, BigInt(zStuds), 0n, 0n, 0n]), heading);
}

const roadSurfaces = new Map<string, RoadPlacement["surface"]>();

export function road(roadwayStuds: number, topLdu = 0): RoadPlacement {
  const key = `${roadwayStuds}|${topLdu}`;
  const surface = roadSurfaces.get(key) ?? plateSurface(roadwayStuds, topLdu);
  roadSurfaces.set(key, surface);
  return { id: 0, x: 0, z: 0, yLdu: 0, rot: 0, surface };
}

function plateSurface(roadwayStuds: number, topLdu: number): RoadPlacement["surface"] {
  const cells = PLATE_STUDS * PLATE_STUDS;
  const top = new Int32Array(cells).fill(topLdu * SIXTEENTHS);
  const stud = new Int32Array(cells).fill(topLdu * SIXTEENTHS);
  const roadway = new Uint8Array(cells);
  const firstRow = (PLATE_STUDS - roadwayStuds) / 2;
  for (let row = firstRow; row < firstRow + roadwayStuds; row++) {
    for (let column = 0; column < PLATE_STUDS; column++) {
      roadway[row * PLATE_STUDS + column] = 1;
      stud[row * PLATE_STUDS + column] = NO_STUD;
    }
  }
  const half = (PLATE_STUDS * STUD) / 2;
  return {
    minX: -half,
    minZ: -half,
    columns: PLATE_STUDS,
    rows: PLATE_STUDS,
    topSixteenths: top,
    studSixteenths: stud,
    road: roadway,
    occupied: new Uint8Array(top.length).fill(1),
  };
}

const STREET_COLUMNS = 48;
const STREET_ROWS = 16;
const SIDEWALK_ROWS = 3;

function userBuiltStreet(): RoadPlacement {
  const cells = STREET_COLUMNS * STREET_ROWS;
  const stud = new Int32Array(cells);
  const roadway = new Uint8Array(cells);
  for (let row = SIDEWALK_ROWS; row < STREET_ROWS - SIDEWALK_ROWS; row++) {
    for (let column = 0; column < STREET_COLUMNS; column++) {
      roadway[row * STREET_COLUMNS + column] = 1;
      stud[row * STREET_COLUMNS + column] = NO_STUD;
    }
  }
  return {
    id: 0,
    x: 0,
    z: 0,
    yLdu: 0,
    rot: 0,
    surface: {
      minX: (-STREET_COLUMNS * STUD) / 2,
      minZ: (-STREET_ROWS * STUD) / 2,
      columns: STREET_COLUMNS,
      rows: STREET_ROWS,
      topSixteenths: new Int32Array(cells),
      studSixteenths: stud,
      road: roadway,
      occupied: new Uint8Array(cells).fill(1),
    },
  };
}

export function crossingTracksOverStreet(
  piece: string,
  pose: Pose16,
): ReadonlyArray<ReadonlyArray<number>> {
  return levelCrossings([userBuiltStreet()], [track(piece, pose)], []).map(
    (crossing) => crossing.tracks,
  );
}

export function crossingsOverStreet(outline: PlanOutline, pose: Pose16, system: string) {
  return levelCrossings(
    [userBuiltStreet()],
    [
      {
        outline: PlacedOutline.ofTrackPiece(outline, pose),
        bedLdu: 0,
        railTopLdu: railTop(system),
      },
    ],
    [rampPart("ldraw:4515")],
  );
}

function midpoint(a: PlanPoint, b: PlanPoint): PlanPoint {
  return [Math.trunc((a[0] + b[0]) / 2), Math.trunc((a[1] + b[1]) / 2)];
}

export function withDegeneratePiecesOnItsBoundary(outline: PlanOutline): PlanOutline {
  const [outer, ...rest] = outline;
  const [first, second, third, fourth] = outer ?? [];
  if (!outer || !first || !second || !third || !fourth) throw new Error("no outer ring to dirty");
  const spike: PlanPoint[] = [second, midpoint(second, third), second];
  const needle: PlanPoint[] = [third, third, fourth];
  return [[first, first, ...spike, ...outer.slice(2)], ...rest, needle];
}

export function straightRunAcross(xStuds = 0, zStuds = 0): CrossingTrack[] {
  return [-24, -8, 8].map((z) => track("ldraw:74746", at(xStuds, zStuds + z, ALONG_Z)));
}

export function clearOf(
  candidate: RampCandidate,
  parts: ReadonlyArray<RampPart>,
  tracks: ReadonlyArray<CrossingTrack>,
) {
  const part = parts.find((r) => r.facts.part === candidate.part);
  if (!part) throw new Error(`unknown ramp ${candidate.part}`);
  const outline = PlacedOutline.onLattice(part.outline, candidate.x, candidate.z, candidate.rot);
  return tracks.every((t) => !t.outline.overlaps(outline));
}

export function onStudLattice([x, z]: readonly [number, number]): boolean {
  return (x - STUD / 2) % STUD === 0 && (z - STUD / 2) % STUD === 0;
}
const SEQUENCES = 60;
const EDITS = 16;
export const PLATE_LDU = PLATE_STUDS * STUD;
const SITE_STUDS = 12 * PLATE_STUDS;
const SITES: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [SITE_STUDS, 0],
  [0, SITE_STUDS],
];
const ROAD_SPOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [PLATE_LDU, 0],
  [0, PLATE_LDU],
  [3 * PLATE_LDU, 0],
  [10, PLATE_LDU],
];
export const RAISED_LDU = 8;
const TRACK_PIECES = ["ldraw:74746", "ldraw:74746", "ldraw:74747", "ldraw:53401"];
const ACROSS_STUDS = [-21, -10, 0, 10, 21, 32, 42, 53, 96];
const ALONG_STUDS = [-16, -8, 0, 8, 24];
const HEADINGS = [0, ALONG_Z, 2 * ALONG_Z, 3 * ALONG_Z];
const BRIDGE_ACROSS_STUDS = 5;
const NEIGHBOUR_ACROSS_STUDS = 10;
const SCRIPTED_EVERY = 6;

export function randomRoad(
  random: () => number,
  id: number,
  [siteX, siteZ]: readonly [number, number] = [0, 0],
): RoadPlacement {
  const [x, z] = pick(random, ROAD_SPOTS);
  const plate = road(pick(random, [20, 20, 12]), random() < 0.1 ? RAISED_LDU : 0);
  return { ...plate, id, x: x + siteX * STUD, z: z + siteZ * STUD, rot: Math.floor(random() * 4) };
}

export function randomTrack(
  random: () => number,
  [siteX, siteZ]: readonly [number, number] = [0, 0],
): CrossingTrack {
  const heading = pick(random, HEADINGS);
  const across = pick(random, ACROSS_STUDS);
  const along = pick(random, ALONG_STUDS);
  const alongZ = heading % (2 * ALONG_Z) !== 0;
  const pose = alongZ
    ? at(siteX + across, siteZ + along, heading)
    : at(siteX + along, siteZ + across, heading);
  return track(pick(random, TRACK_PIECES), pose, random() < 0.1 ? RAISED_LDU : 0);
}

function without<T>(items: ReadonlyArray<T>, gone: number): T[] {
  return items.filter((_, index) => index !== gone);
}

function siteOf(placement: RoadPlacement): number {
  return SITES.findIndex(
    ([x, z]) => Math.abs(placement.x - x * STUD) + Math.abs(placement.z - z * STUD) < 8 * PLATE_LDU,
  );
}

function abutAtAStep(a: RoadPlacement, b: RoadPlacement): boolean {
  const apart = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
  return apart === PLATE_LDU && a.surface.topSixteenths[0] !== b.surface.topSixteenths[0];
}
export function crossingEditSequences(thread: number, count: number) {
  const random = seeded(0xc055);
  const parts = [rampPart("ldraw:4515"), rampPart("ldraw:3297")];
  const seen = {
    crossed: 0,
    merged: 0,
    split: 0,
    unchanged: 0,
    manySites: 0,
    bridgedMerge: 0,
    bridgedSplit: 0,
    roadUnderTrack: 0,
    sharedId: 0,
    adjacentBeds: 0,
    repeated: 0,
    reordered: 0,
  };
  let nextId = 0;
  for (let sequence = 0; sequence < SEQUENCES; sequence++) {
    const selected = sequence % count === thread;
    const gate = new LevelCrossings(parts);
    const scripted = sequence % SCRIPTED_EVERY === 0;
    const [scriptX, scriptZ] = SITES[1] ?? [0, 0];
    let roads: RoadPlacement[] = SITES.map((site, index) =>
      scripted && index === 1
        ? { ...road(20), id: nextId++, x: scriptX * STUD, z: scriptZ * STUD }
        : randomRoad(random, nextId++, site),
    );
    let tracks: CrossingTrack[] = SITES.flatMap(([x, z]) => straightRunAcross(x, z));
    let before = selected ? levelCrossings(roads, tracks, parts) : [];
    if (selected) expect(gate.crossings(roads, tracks)).toEqual(before);
    let checked = { roads, tracks };
    const check = (kind: string) => {
      if (!selected) return;
      const expected =
        roads === checked.roads && tracks === checked.tracks
          ? before
          : levelCrossings(roads, tracks, parts);
      checked = { roads, tracks };
      expect(gate.crossings(roads, tracks)).toEqual(expected);
      const ids = new Set(roads.map((r) => r.id));
      if (ids.size < roads.length) seen.sharedId++;
      const roadsById = (id: number) => roads.filter((r) => r.id === id);
      const sites = new Set(
        expected.flatMap((c) => c.roads.flatMap((id) => roadsById(id).map(siteOf))),
      );
      if (sites.size >= 3) seen.manySites++;
      const crossed = expected.flatMap((c) => c.roads.flatMap(roadsById));
      if (crossed.some((a) => crossed.some((b) => abutAtAStep(a, b)))) seen.adjacentBeds++;
      if (expected.length > 0) seen.crossed++;
      if (expected.length < before.length && tracks.length > 0) seen.merged++;
      if (expected.length > before.length && before.length > 0) seen.split++;
      if (kind === "track added" && expected.length < before.length) seen.bridgedMerge++;
      if (kind === "track removed" && expected.length > before.length) seen.bridgedSplit++;
      if (kind === "road added" && expected.length > before.length) seen.roadUnderTrack++;
      if (JSON.stringify(expected) === JSON.stringify(before)) seen.unchanged++;
      before = expected;
    };
    if (scripted) {
      const across = (studs: number, bedLdu = 0) =>
        track("ldraw:74746", at(scriptX + studs, scriptZ, ALONG_Z), bedLdu);
      tracks = [...tracks, across(NEIGHBOUR_ACROSS_STUDS)];
      check("track added");
      const bridge = across(BRIDGE_ACROSS_STUDS);
      tracks = [...tracks, bridge];
      check("track added");
      tracks = tracks.filter((t) => t !== bridge);
      check("track removed");
      const raised = { ...road(20, RAISED_LDU), id: nextId++ };
      roads = [...roads, { ...raised, x: scriptX * STUD + PLATE_LDU, z: scriptZ * STUD }];
      check("road added");
      tracks = [...tracks, across(PLATE_STUDS / 2 - 1), across(PLATE_STUDS / 2 + 4, RAISED_LDU)];
      check("track added");
    }
    for (let edit = 0; edit < EDITS; edit++) {
      const roll = random();
      const site = pick(random, SITES);
      let kind = "other";
      if (roll < 0.13) {
        const reuse = roads.length > 0 && random() < 0.15;
        const id = reuse ? (roads[0]?.id ?? nextId++) : nextId++;
        roads = [...roads, randomRoad(random, id, site)];
        kind = "road added";
      } else if (roll < 0.22 && roads.length > 0) {
        roads = without(roads, Math.floor(random() * roads.length));
      } else if (roll < 0.47) {
        tracks = [...tracks, randomTrack(random, site)];
        kind = "track added";
      } else if (roll < 0.67 && tracks.length > 0) {
        tracks = without(tracks, Math.floor(random() * tracks.length));
        kind = "track removed";
      } else if (roll < 0.73 && tracks.length > 0) {
        tracks = [...tracks, pick(random, tracks)];
        if (selected) seen.repeated++;
      } else if (roll < 0.8 && tracks.length > 0) {
        const slot = Math.floor(random() * tracks.length);
        const old = tracks[slot];
        if (old) tracks = tracks.map((t, i) => (i === slot ? { ...old } : t));
      } else if (roll < 0.84) {
        tracks = tracks.toReversed();
        if (selected) seen.reordered++;
      } else if (roll < 0.88) {
        roads = roads.toReversed();
        if (selected) seen.reordered++;
      }
      check(kind);
    }
  }
  return seen;
}
