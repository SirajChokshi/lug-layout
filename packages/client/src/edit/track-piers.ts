import {
  LIBRARY_PART_CATALOG,
  PART_BUNDLE_LOADER,
  type CatalogCrosswalk,
  type ILibraryPartCatalog,
  type IPartBundleLoader,
} from "@brr/catalog";
import type { BundleLod, LibraryPartsFile, ManifestPart } from "@brr/schema/bundle";
import {
  AXIS_POS_Y,
  ConnectorTable,
  GENDER_MALE,
  type PlacementPose,
  type SnapMating,
  type SnapShapes,
} from "@brr/domain";
import type { WorldBox } from "@brr/render";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { PLACEABLE_CATALOG, SNAP_MATING, SNAP_SHAPES, WORLD_SESSION } from "../tokens.ts";
import type { IWorldSession } from "./world-session.ts";
import { PLATE_LDU, STUD_LDU, planeHypot } from "@brr/math";
import type { Placeable } from "./placeable.ts";
import {
  flatPierStack,
  pierCap,
  pierColors,
  pierCourse,
  pierFile,
  pierKitFor,
  pierKits,
  pierStack,
  solidCourse,
  type PierCourse,
  type PierKit,
} from "./pier-kit.ts";
import { posedBox, posedCell } from "./placed-chunks.ts";
import { cellKey } from "./track-obstacles.ts";

const ON_LATTICE = 1;
const QUARTER_TURNS = 4;
const X = 0;
const Y = 1;
const Z = 2;
const NOTHING_PRODUCED: ReadonlyArray<number> = [];

export interface PierSite {
  readonly x: number;
  readonly z: number;
  readonly rot: number;
  readonly mates: number;
}

function topStuds(pier: Placeable): ReadonlyArray<readonly [number, number]> {
  const { onLattice, cellX, cellZ, baseLdu } = pier.studLattice;
  let top = Number.NEGATIVE_INFINITY;
  for (let s = 0; s < onLattice.length; s++) {
    if (onLattice[s] === ON_LATTICE) top = Math.max(top, baseLdu[s] ?? 0);
  }
  const studs: Array<readonly [number, number]> = [];
  for (let s = 0; s < onLattice.length; s++) {
    if (onLattice[s] === ON_LATTICE && baseLdu[s] === top)
      studs.push([cellX[s] ?? 0, cellZ[s] ?? 0]);
  }
  return studs;
}

export function pierTopLdu(pier: Placeable): number | null {
  const { onLattice, baseLdu } = pier.studLattice;
  let top: number | null = null;
  for (let s = 0; s < onLattice.length; s++) {
    if (onLattice[s] === ON_LATTICE)
      top = Math.max(top ?? Number.NEGATIVE_INFINITY, baseLdu[s] ?? 0);
  }
  return top;
}

interface RankedSite extends PierSite {
  readonly distance: number;
  readonly grounded: number;
}

export type PierGrounding = (posed: WorldBox) => number;

const UNGROUNDED: PierGrounding = () => 0;

function ranked(a: RankedSite, b: RankedSite): number {
  return (
    b.mates - a.mates ||
    b.grounded - a.grounded ||
    a.distance - b.distance ||
    a.rot - b.rot ||
    a.x - b.x ||
    a.z - b.z
  );
}

function siteAt(
  pier: Placeable,
  x: number,
  z: number,
  rot: number,
  mates: number,
  centreX: number,
  centreZ: number,
  grounding: PierGrounding,
): RankedSite {
  const box = posedBox(pier.box, x, z, 0, rot);
  const dx = (box.minX + box.maxX) / 2 - centreX;
  const dz = (box.minZ + box.maxZ) / 2 - centreZ;
  return { x, z, rot, mates, distance: planeHypot(dx, dz), grounded: grounding(box) };
}

function bestFirst(sites: Iterable<RankedSite>): ReadonlyArray<PierSite> {
  return [...sites].toSorted(ranked).map(({ x, z, rot, mates }) => ({ x, z, rot, mates }));
}

export function flatPierSites(
  pier: Placeable,
  points: Float64Array,
  centreX: number,
  centreZ: number,
  grounding: PierGrounding = UNGROUNDED,
): ReadonlyArray<PierSite> {
  const sites = new Map<string, RankedSite>();
  for (let rot = 0; rot < QUARTER_TURNS; rot++) {
    const top = posedBox(pier.box, 0, 0, 0, rot);
    for (let i = 0; i < points.length; i += 2) {
      const px = points[i] ?? 0;
      const pz = points[i + 1] ?? 0;
      for (let x = latticeAbove(px - top.maxX); x + top.minX < px; x += STUD_LDU) {
        for (let z = latticeAbove(pz - top.maxZ); z + top.minZ < pz; z += STUD_LDU) {
          const key = `${rot}:${x}:${z}`;
          if (sites.has(key)) continue;
          const mates = pointsUnder(points, x + top.minX, z + top.minZ, x + top.maxX, z + top.maxZ);
          sites.set(key, siteAt(pier, x, z, rot, mates, centreX, centreZ, grounding));
        }
      }
    }
  }
  return bestFirst(sites.values());
}

function latticeAbove(ldu: number): number {
  return (Math.floor(ldu / STUD_LDU) + 1) * STUD_LDU;
}

function pointsUnder(
  points: Float64Array,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
): number {
  let under = 0;
  for (let i = 0; i < points.length; i += 2) {
    const px = points[i] ?? 0;
    const pz = points[i + 1] ?? 0;
    if (px > minX && px < maxX && pz > minZ && pz < maxZ) under++;
  }
  return under;
}

export function pierSites(
  pier: Placeable,
  antiStuds: Int32Array,
  centreX: number,
  centreZ: number,
  grounding: PierGrounding = UNGROUNDED,
): ReadonlyArray<PierSite> {
  const studs = topStuds(pier);
  const [first] = studs;
  if (!first || antiStuds.length === 0) return [];
  const under = new Set<number>();
  for (let i = 0; i < antiStuds.length; i += 2) {
    under.add(cellKey(antiStuds[i] ?? 0, antiStuds[i + 1] ?? 0));
  }
  const cell = new Int32Array(2);
  const sites = new Map<string, RankedSite>();
  for (let rot = 0; rot < QUARTER_TURNS; rot++) {
    posedCell(0, 0, rot, first[0], first[1], cell);
    const firstX = cell[0] ?? 0;
    const firstZ = cell[1] ?? 0;
    for (let i = 0; i < antiStuds.length; i += 2) {
      const x = ((antiStuds[i] ?? 0) - firstX) * STUD_LDU;
      const z = ((antiStuds[i + 1] ?? 0) - firstZ) * STUD_LDU;
      const key = `${rot}:${x}:${z}`;
      if (sites.has(key)) continue;
      let mates = 0;
      for (const [sx, sz] of studs) {
        posedCell(x, z, rot, sx, sz, cell);
        if (under.has(cellKey(cell[0] ?? 0, cell[1] ?? 0))) mates++;
      }
      sites.set(key, siteAt(pier, x, z, rot, mates, centreX, centreZ, grounding));
    }
  }
  return bestFirst(sites.values());
}

const PIER_PARTS_LOD: BundleLod = "standard";
const PIER_COLOR_ID = 0;
const ON_THE_TABLE = 0;

export interface PierPiece {
  readonly indices: ReadonlyArray<number>;
  readonly bottomLdu: number;
  readonly antiStuds: Int32Array;
  readonly heldAntiStuds: Int32Array;
  readonly restPoints: Float64Array;
  readonly trackColor: number | null;
  readonly centreX: number;
  readonly centreZ: number;
}

export interface PierRequest {
  readonly pieces: ReadonlyArray<PierPiece>;
  readonly fits: (
    pier: Placeable,
    pose: PlacementPose,
    posed: WorldBox,
    piece: PierPiece,
  ) => boolean;
  readonly grounding: PierGrounding;
  readonly studsChecked: (item: string) => Promise<void>;
}

export interface ITrackPiers {
  piersFor(request: PierRequest): Promise<ReadonlyArray<PlacementPose>>;
}

interface PierParts {
  readonly kits: ReadonlyArray<PierKit>;
  readonly produced: (part: string) => ReadonlyArray<number>;
}

interface PierChoice {
  readonly kit: PierKit;
  readonly stack: ReadonlyArray<PierCourse>;
  readonly top: (pier: Placeable) => number | null;
  readonly sites: (pier: Placeable, piece: PierPiece) => ReadonlyArray<PierSite>;
}

interface Siting {
  readonly refs: Map<string, number | null>;
  readonly taken: WorldBox[];
  readonly parts: PierParts;
  readonly request: PierRequest;
}

interface Sited {
  readonly pose: PlacementPose | null;
  readonly held: boolean;
}

const NOT_SITED: Sited = { pose: null, held: false };

function flatTopLdu(pier: Placeable): number {
  return pier.box.max[Y];
}

function planOverlap(a: WorldBox, b: WorldBox): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;
}

function producedColors(
  file: LibraryPartsFile,
  crosswalk: CatalogCrosswalk,
): ReadonlyMap<string, ReadonlyArray<number>> {
  const { rebrickable, colorCount, colors } = file.parts;
  const byRebrickable = new Map<string, ReadonlyArray<number>>();
  let at = 0;
  for (let i = 0; i < rebrickable.length; i++) {
    const count = colorCount[i] ?? 0;
    const element = rebrickable[i] ?? "";
    if (!byRebrickable.has(element)) byRebrickable.set(element, colors.slice(at, at + count));
    at += count;
  }
  const byPart = new Map<string, ReadonlyArray<number>>();
  for (const [part, ids] of crosswalk.parts) {
    const produced = ids.rebrickable === null ? undefined : byRebrickable.get(ids.rebrickable);
    if (produced) byPart.set(part, produced);
  }
  return byPart;
}

function hasUpwardStud(table: ConnectorTable): boolean {
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] === GENDER_MALE && table.axis[c] === AXIS_POS_Y) return true;
  }
  return false;
}

function wholePlatesOnCells({ bounds }: ManifestPart): boolean {
  const width = bounds.max[X] - bounds.min[X];
  const depth = bounds.max[Z] - bounds.min[Z];
  const height = bounds.max[Y] - bounds.min[Y];
  return (
    width > 0 &&
    depth > 0 &&
    height > 0 &&
    width % STUD_LDU === 0 &&
    depth % STUD_LDU === 0 &&
    height % PLATE_LDU === 0
  );
}

function refKey(stack: ReadonlyArray<PierCourse>, colors: ReadonlyArray<number>): string {
  return stack.map((course, i) => `${course.part}@${colors[i] ?? ""}`).join("/");
}

@injectable()
export class TrackPiers implements ITrackPiers {
  private parts: Promise<PierParts> | null = null;

  constructor(
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(LIBRARY_PART_CATALOG) private readonly library: ILibraryPartCatalog,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(SNAP_MATING) private readonly mating: SnapMating,
  ) {}

  async piersFor(request: PierRequest): Promise<ReadonlyArray<PlacementPose>> {
    const parts = await this.pierParts();
    const siting: Siting = { refs: new Map(), taken: [], parts, request };
    const chosen: PlacementPose[] = [];
    for (const piece of request.pieces) {
      const { bottomLdu } = piece;
      if (bottomLdu <= 0 || bottomLdu % PLATE_LDU !== 0) continue;
      const pose = await this.pierFor(piece, siting);
      if (pose) chosen.push(pose);
    }
    return chosen;
  }

  private async pierFor(piece: PierPiece, siting: Siting): Promise<PlacementPose | null> {
    const { kits } = siting.parts;
    const { grounding } = siting.request;
    const stud = this.studChoice(piece, kits, grounding);
    if (stud) {
      const { pose, held } = await this.sited(stud, piece, siting);
      if (pose || held) return pose;
    }
    for (const flat of this.flatChoices(piece, kits, grounding)) {
      const { pose } = await this.sited(flat, piece, siting);
      if (pose) return pose;
    }
    return null;
  }

  private studChoice(
    piece: PierPiece,
    kits: PierParts["kits"],
    grounding: PierGrounding,
  ): PierChoice | null {
    const kit = pierKitFor(kits, piece.heldAntiStuds);
    const stack = kit && pierStack(kit, piece.bottomLdu / PLATE_LDU);
    if (!kit || !stack) return null;
    return {
      kit,
      stack,
      top: pierTopLdu,
      sites: (pier, held) => pierSites(pier, held.antiStuds, held.centreX, held.centreZ, grounding),
    };
  }

  private *flatChoices(
    piece: PierPiece,
    kits: PierParts["kits"],
    grounding: PierGrounding,
  ): Generator<PierChoice> {
    const plates = piece.bottomLdu / PLATE_LDU;
    if (piece.restPoints.length === 0) return;
    for (const capped of kits) {
      const flat = flatPierStack(capped, plates, this.mating);
      if (!flat) continue;
      yield {
        kit: capped,
        stack: flat,
        top: flatTopLdu,
        sites: (pier, held) =>
          flatPierSites(pier, held.restPoints, held.centreX, held.centreZ, grounding),
      };
    }
  }

  private async sited(
    { kit, stack, top, sites }: PierChoice,
    piece: PierPiece,
    { refs, taken, parts, request }: Siting,
  ): Promise<Sited> {
    const colors = pierColors(stack, piece.trackColor, parts.produced);
    if (!colors) return NOT_SITED;
    const key = refKey(stack, colors);
    if (!refs.has(key)) {
      const file = pierFile(kit, stack, colors);
      refs.set(key, file && (await this.pierRef(file.name, file.text, request.studsChecked)));
    }
    const refId = refs.get(key) ?? null;
    const pier = refId === null ? null : this.catalog.placeables()[refId];
    if (refId === null || !pier || top(pier) !== piece.bottomLdu) return NOT_SITED;
    let held = false;
    for (const site of sites(pier, piece)) {
      if (site.mates === 0) break;
      held = true;
      const { x, z, rot } = site;
      const pose = { refId, colorId: PIER_COLOR_ID, x, z, yPlates: ON_THE_TABLE, rot };
      const posed = posedBox(pier.box, x, z, ON_THE_TABLE, rot);
      if (taken.some((other) => planOverlap(other, posed))) continue;
      if (!request.fits(pier, pose, posed, piece)) continue;
      taken.push(posed);
      return { pose, held };
    }
    return { pose: null, held };
  }

  private pierParts(): Promise<PierParts> {
    this.parts ??= this.measureParts().catch((error: unknown) => {
      this.parts = null;
      throw error;
    });
    return this.parts;
  }

  private async measureParts(): Promise<PierParts> {
    const [manifest, crosswalk, library] = await Promise.all([
      this.loader.loadManifest(PIER_PARTS_LOD),
      this.loader.loadCrosswalk(PIER_PARTS_LOD),
      this.library.load(),
    ]);
    const colors = library
      ? producedColors(library.file, crosswalk)
      : new Map<string, ReadonlyArray<number>>();
    const produced = (part: string) => colors.get(part) ?? NOTHING_PRODUCED;
    const candidates = manifest.parts.filter(
      (part) => produced(part.id).length > 0 && wholePlatesOnCells(part),
    );
    const tables = await Promise.all(candidates.map((part) => this.connectors(part)));
    const courses: PierCourse[] = [];
    const capCandidates: Array<{ part: ManifestPart; table: ConnectorTable }> = [];
    candidates.forEach((part, i) => {
      const table = tables[i];
      if (!table) return;
      const course = pierCourse(part.id, table, part.bounds, this.mating, this.shapes);
      if (course) courses.push(course);
      else if (!hasUpwardStud(table)) capCandidates.push({ part, table });
    });
    const capAssets = await this.loader.loadPartSet(
      PIER_PARTS_LOD,
      capCandidates.map(({ part }) => part.id),
      [],
    );
    const caps = capCandidates.flatMap(({ part, table }, i) => {
      const asset = capAssets.parts[i];
      if (asset?.id !== part.id) return [];
      const cap = pierCap(part.id, table, part.bounds, asset.topSurface);
      return cap ? [{ cap, asset }] : [];
    });
    const assets = await this.loader.loadPartSet(
      PIER_PARTS_LOD,
      courses.map((course) => course.part),
      [],
    );
    const solid = courses.filter((course, i) => {
      const asset = assets.parts[i];
      return asset !== undefined && asset.id === course.part && solidCourse(course, asset);
    });
    const solidCaps = caps.flatMap(({ cap, asset }) => (solidCourse(cap, asset) ? [cap] : []));
    return { kits: pierKits(solid, this.mating, solidCaps), produced };
  }

  private async connectors(part: ManifestPart): Promise<ConnectorTable | null> {
    const loaded = await this.loader.readPartConnectors(PIER_PARTS_LOD, part.id);
    if (loaded.kind !== "loaded") return null;
    return ConnectorTable.fromColumns(loaded.connectors, this.shapes, part.id);
  }

  private async pierRef(
    name: string,
    text: string,
    studsChecked: (item: string) => Promise<void>,
  ): Promise<number | null> {
    const bytes = new TextEncoder().encode(text);
    const added = await this.session.addModelFile({ name, bytes }, "quiet");
    if (added.kind === "refused") return null;
    await studsChecked(added.item);
    return this.catalog.itemRefId(added.item);
  }
}
