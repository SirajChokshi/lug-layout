import {
  LIBRARY_PART_CATALOG,
  PART_BUNDLE_LOADER,
  type CatalogCrosswalk,
  type ILibraryPartCatalog,
  type IPartBundleLoader,
} from "@brr/catalog";
import type { BundleLod, LibraryPartsFile, ManifestPart } from "@brr/schema/bundle";
import { ConnectorTable, type PlacementPose, type SnapMating, type SnapShapes } from "@brr/domain";
import type { WorldBox } from "@brr/render";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { PLACEABLE_CATALOG, SNAP_MATING, SNAP_SHAPES, WORLD_SESSION } from "../tokens.ts";
import type { IWorldSession } from "./world-session.ts";
import { PLATE_LDU, STUD_LDU, planeHypot } from "@brr/math";
import type { Placeable } from "./placeable.ts";
import {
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
}

function ranked(a: RankedSite, b: RankedSite): number {
  return b.mates - a.mates || a.distance - b.distance || a.rot - b.rot || a.x - b.x || a.z - b.z;
}

export function pierSites(
  pier: Placeable,
  antiStuds: Int32Array,
  centreX: number,
  centreZ: number,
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
      const box = posedBox(pier.box, x, z, 0, rot);
      const dx = (box.minX + box.maxX) / 2 - centreX;
      const dz = (box.minZ + box.maxZ) / 2 - centreZ;
      sites.set(key, { x, z, rot, mates, distance: planeHypot(dx, dz) });
    }
  }
  return [...sites.values()].toSorted(ranked).map(({ x, z, rot, mates }) => ({ x, z, rot, mates }));
}

const PIER_PARTS_LOD: BundleLod = "standard";
const PIER_COLOR_ID = 0;
const ON_THE_TABLE = 0;

export interface PierPiece {
  readonly indices: ReadonlyArray<number>;
  readonly bottomLdu: number;
  readonly antiStuds: Int32Array;
  readonly heldAntiStuds: Int32Array;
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
  readonly studsChecked: (item: string) => Promise<void>;
}

export interface ITrackPiers {
  piersFor(request: PierRequest): Promise<ReadonlyArray<PlacementPose>>;
}

interface PierParts {
  readonly kits: ReadonlyArray<PierKit>;
  readonly produced: (part: string) => ReadonlyArray<number>;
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
    const { kits, produced } = await this.pierParts();
    const refs = new Map<string, number | null>();
    const chosen: PlacementPose[] = [];
    const taken: WorldBox[] = [];
    for (const piece of request.pieces) {
      const { bottomLdu } = piece;
      if (bottomLdu <= 0 || bottomLdu % PLATE_LDU !== 0) continue;
      const kit = pierKitFor(kits, piece.heldAntiStuds);
      const stack = kit && pierStack(kit, bottomLdu / PLATE_LDU);
      const colors = stack && pierColors(stack, piece.trackColor, produced);
      if (!kit || !stack || !colors) continue;
      const key = refKey(stack, colors);
      if (!refs.has(key)) {
        const file = pierFile(kit, stack, colors);
        refs.set(key, file && (await this.pierRef(file.name, file.text, request.studsChecked)));
      }
      const refId = refs.get(key) ?? null;
      const pier = refId === null ? null : this.catalog.placeables()[refId];
      if (refId === null || !pier || pierTopLdu(pier) !== bottomLdu) continue;
      for (const site of pierSites(pier, piece.antiStuds, piece.centreX, piece.centreZ)) {
        const { x, z, rot } = site;
        const pose = { refId, colorId: PIER_COLOR_ID, x, z, yPlates: ON_THE_TABLE, rot };
        const posed = posedBox(pier.box, x, z, ON_THE_TABLE, rot);
        if (taken.some((other) => planOverlap(other, posed))) continue;
        if (!request.fits(pier, pose, posed, piece)) continue;
        chosen.push(pose);
        taken.push(posed);
        break;
      }
    }
    return chosen;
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
    const courses = await Promise.all(candidates.map((part) => this.course(part)));
    const measured = courses.filter((course): course is PierCourse => course !== null);
    const assets = await this.loader.loadPartSet(
      PIER_PARTS_LOD,
      measured.map((course) => course.part),
      [],
    );
    const solid = measured.filter((course, i) => {
      const asset = assets.parts[i];
      return asset !== undefined && asset.id === course.part && solidCourse(course, asset);
    });
    return { kits: pierKits(solid, this.mating), produced };
  }

  private async course(part: ManifestPart): Promise<PierCourse | null> {
    const loaded = await this.loader.readPartConnectors(PIER_PARTS_LOD, part.id);
    if (loaded.kind !== "loaded") return null;
    const table = ConnectorTable.fromColumns(loaded.connectors, this.shapes, part.id);
    return pierCourse(part.id, table, part.bounds, this.mating, this.shapes);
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
