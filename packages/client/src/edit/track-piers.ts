import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import type { BundleLod } from "@brr/schema/bundle";
import type { PlacementPose } from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { PLACEABLE_CATALOG, WORLD_SESSION } from "../tokens.ts";
import type { IWorldSession } from "./world-session.ts";
import { BOX_FLOATS } from "./local-box.ts";
import type { Placeable } from "./placeable.ts";
import {
  pierColors,
  pierFile,
  pierKits,
  pierStack,
  type PierFile,
  type PierKit,
} from "./pier-kit.ts";
import { PierSites, pierGeometry, type PierGeometry } from "./pier-sites.ts";
import { posedBoxInto } from "./placed-chunks.ts";

const PIER_PARTS_LOD: BundleLod = "standard";
const PIER_COLOR_ID = 0;
const ON_THE_TABLE = 0;
const NO_TRACK_COLOR = -1;
const NOT_PREPARED = -1;
const MIN_X = 0;
const MIN_Z = 2;
const MAX_X = 3;
const MAX_Z = 5;
const NO_PIERS: ReadonlyArray<PlacementPose> = [];

export interface PierPiece {
  readonly indices: ReadonlyArray<number>;
  readonly bottomLdu: number;
  readonly antiStuds: Int32Array;
  readonly heldAntiStuds: Int32Array;
  readonly trackColor: number | null;
  readonly centreX: number;
  readonly centreZ: number;
}

export type PierFits = (
  pier: Placeable,
  pose: PlacementPose,
  posed: Float64Array,
  piece: PierPiece,
) => boolean;

export interface PierRequest {
  readonly pieces: ReadonlyArray<PierPiece>;
  readonly fits: PierFits;
}

export interface PierWant {
  readonly heldAntiStuds: Int32Array;
  readonly bottomLdu: number;
  readonly trackColor: number | null;
}

export interface ITrackPiers {
  prepare(wants: ReadonlyArray<PierWant>): void;
  chosen(request: PierRequest): ReadonlyArray<PlacementPose> | null;
  piersFor(request: PierRequest): Promise<ReadonlyArray<PlacementPose>>;
}

interface PierOffer {
  refId: number;
  settled: boolean;
  readonly ready: Promise<void>;
}

class PierOffers {
  private readonly byKit: Array<Map<number, Map<number, PierOffer>>> = [];

  get(kit: number, heightPlates: number, trackColor: number): PierOffer | undefined {
    return this.byKit[kit]?.get(heightPlates)?.get(trackColor);
  }

  set(kit: number, heightPlates: number, trackColor: number, offer: PierOffer): void {
    const heights = (this.byKit[kit] ??= new Map());
    let colors = heights.get(heightPlates);
    if (!colors) {
      colors = new Map();
      heights.set(heightPlates, colors);
    }
    colors.set(trackColor, offer);
  }

  drop(kit: number, heightPlates: number, trackColor: number, offer: PierOffer): void {
    const colors = this.byKit[kit]?.get(heightPlates);
    if (colors?.get(trackColor) === offer) colors.delete(trackColor);
  }
}

function heightOf(bottomLdu: number): number | null {
  return bottomLdu > 0 && bottomLdu % PLATE_LDU === 0 ? bottomLdu / PLATE_LDU : null;
}

export function pierPose(refId: number, x: number, z: number, rot: number): PlacementPose {
  return { refId, colorId: PIER_COLOR_ID, x, z, yPlates: ON_THE_TABLE, rot };
}

@injectable()
export class TrackPiers implements ITrackPiers {
  private kits: Promise<ReadonlyArray<PierKit>> | null = null;
  private loadedKits: ReadonlyArray<PierKit> | null = null;
  private readonly offers = new PierOffers();
  private readonly geometries = new WeakMap<Placeable, PierGeometry | null>();
  private readonly sites = new PierSites();
  private readonly posed = new Float64Array(BOX_FLOATS);
  private taken = new Float64Array(BOX_FLOATS);
  private takenCount = 0;

  constructor(
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
  ) {}

  prepare(wants: ReadonlyArray<PierWant>): void {
    if (wants.length === 0) return;
    void this.kitList().then(
      (kits) => {
        for (const want of wants) void this.offer(kits, want).ready.catch(() => undefined);
      },
      () => undefined,
    );
  }

  chosen(request: PierRequest): ReadonlyArray<PlacementPose> | null {
    const kits = this.loadedKits;
    if (!kits) return null;
    const { pieces, fits } = request;
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p];
      const offer = piece && this.preparedFor(kits, piece);
      if (offer === undefined || (offer !== null && !offer.settled)) return null;
    }
    this.takenCount = 0;
    let chosen: PlacementPose[] | null = null;
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p];
      const refId = piece ? (this.preparedFor(kits, piece)?.refId ?? NOT_PREPARED) : NOT_PREPARED;
      const pier = refId === NOT_PREPARED ? null : this.catalog.placeables()[refId];
      if (!piece || !pier) continue;
      const pose = this.firstFitting(pier, refId, piece, fits);
      if (pose) (chosen ??= []).push(pose);
    }
    return chosen ?? NO_PIERS;
  }

  async piersFor(request: PierRequest): Promise<ReadonlyArray<PlacementPose>> {
    const kits = await this.kitList();
    const offers: Array<Promise<void>> = [];
    for (const piece of request.pieces) {
      if (heightOf(piece.bottomLdu) !== null) offers.push(this.offer(kits, piece).ready);
    }
    await Promise.all(offers);
    return this.chosen(request) ?? NO_PIERS;
  }

  private preparedFor(
    kits: ReadonlyArray<PierKit>,
    piece: PierPiece,
  ): PierOffer | null | undefined {
    const height = heightOf(piece.bottomLdu);
    if (height === null) return null;
    const kit = this.sites.kitOf(kits, piece.heldAntiStuds);
    if (kit < 0) return null;
    return this.offers.get(kit, height, piece.trackColor ?? NO_TRACK_COLOR);
  }

  private firstFitting(
    pier: Placeable,
    refId: number,
    piece: PierPiece,
    fits: PierFits,
  ): PlacementPose | null {
    const geometry = this.geometryOf(pier);
    if (!geometry || geometry.topLdu !== piece.bottomLdu) return null;
    const sites = this.sites;
    const count = sites.rank(geometry, pier.box, piece.antiStuds, piece.centreX, piece.centreZ);
    for (let rank = 0; rank < count; rank++) {
      const x = sites.x(rank);
      const z = sites.z(rank);
      const rot = sites.rot(rank);
      posedBoxInto(pier.box, x, z, ON_THE_TABLE, rot, this.posed);
      if (this.overlapsTaken()) continue;
      const pose = pierPose(refId, x, z, rot);
      if (!fits(pier, pose, this.posed, piece)) continue;
      this.take();
      return pose;
    }
    return null;
  }

  private geometryOf(pier: Placeable): PierGeometry | null {
    const known = this.geometries.get(pier);
    if (known !== undefined) return known;
    const geometry = pierGeometry(pier);
    this.geometries.set(pier, geometry);
    return geometry;
  }

  private overlapsTaken(): boolean {
    const posed = this.posed;
    for (let t = 0; t < this.takenCount; t++) {
      const at = t * BOX_FLOATS;
      if (
        (this.taken[at + MIN_X] ?? 0) < (posed[MAX_X] ?? 0) &&
        (posed[MIN_X] ?? 0) < (this.taken[at + MAX_X] ?? 0) &&
        (this.taken[at + MIN_Z] ?? 0) < (posed[MAX_Z] ?? 0) &&
        (posed[MIN_Z] ?? 0) < (this.taken[at + MAX_Z] ?? 0)
      ) {
        return true;
      }
    }
    return false;
  }

  private take(): void {
    const at = this.takenCount * BOX_FLOATS;
    if (at + BOX_FLOATS > this.taken.length) {
      const grown = new Float64Array(this.taken.length * 2);
      grown.set(this.taken);
      this.taken = grown;
    }
    this.taken.set(this.posed, at);
    this.takenCount++;
  }

  private offer(kits: ReadonlyArray<PierKit>, want: PierWant): PierOffer {
    const height = heightOf(want.bottomLdu);
    const kit = this.sites.kitOf(kits, want.heldAntiStuds);
    const color = want.trackColor ?? NO_TRACK_COLOR;
    const known = height === null || kit < 0 ? undefined : this.offers.get(kit, height, color);
    if (known) return known;
    const chosenKit = kits[kit];
    const stack = chosenKit && height !== null ? pierStack(chosenKit, height) : null;
    const colors = stack && pierColors(stack, want.trackColor);
    const file = chosenKit && stack && colors ? pierFile(chosenKit, stack, colors) : null;
    const offer: PierOffer = {
      refId: NOT_PREPARED,
      settled: file === null,
      ready:
        file === null
          ? Promise.resolve()
          : this.imported(file).then((refId) => {
              offer.refId = refId;
              offer.settled = true;
            }),
    };
    if (height !== null && kit >= 0) {
      this.offers.set(kit, height, color, offer);
      offer.ready.catch(() => this.offers.drop(kit, height, color, offer));
    }
    return offer;
  }

  private async imported(file: PierFile): Promise<number> {
    const bytes = new TextEncoder().encode(file.text);
    const added = await this.session.addModelFile({ name: file.name, bytes }, "offer");
    if (added.kind === "refused") return NOT_PREPARED;
    return this.catalog.itemRefId(added.item) ?? NOT_PREPARED;
  }

  private kitList(): Promise<ReadonlyArray<PierKit>> {
    this.kits ??= this.loader.loadManifest(PIER_PARTS_LOD).then(
      ({ pierCourses }) => {
        const kits = pierKits(pierCourses);
        this.loadedKits = kits;
        return kits;
      },
      (error: unknown) => {
        this.kits = null;
        throw error;
      },
    );
    return this.kits;
  }
}
