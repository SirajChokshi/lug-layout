import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import type { BundleLod } from "@brr/schema/bundle";
import type { PlacementPose } from "@brr/domain";
import { PLATE_LDU, STUD_LDU } from "@brr/math";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { PLACEABLE_CATALOG, WORLD_SESSION } from "../tokens.ts";
import type { IWorldSession } from "./world-session.ts";
import { BOX_FLOATS } from "./local-box.ts";
import type { Placeable } from "./placeable.ts";
import {
  flatPierStack,
  pierColors,
  pierFile,
  pierKits,
  pierStack,
  type PierFile,
  type PierKit,
} from "./pier-kit.ts";
import {
  PierSites,
  UNGROUNDED,
  pierGeometry,
  type PierGeometry,
  type PierGrounding,
} from "./pier-sites.ts";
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
const Y = 1;
const STUD_TOP = 0;
const FLAT_TOP = 1;
const TOPS = 2;
const NO_PIERS: ReadonlyArray<PlacementPose> = [];

type PierTop = typeof STUD_TOP | typeof FLAT_TOP;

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

export type PierFits = (
  pier: Placeable,
  pose: PlacementPose,
  posed: Float64Array,
  piece: PierPiece,
) => boolean;

export interface PierGroundSource {
  around(minX: number, minZ: number, maxX: number, maxZ: number): void;
  readonly grounded: PierGrounding;
}

export interface PierRequest {
  readonly pieces: ReadonlyArray<PierPiece>;
  readonly fits: PierFits;
  readonly ground?: PierGroundSource;
}

export interface PierWant {
  readonly heldAntiStuds: Int32Array;
  readonly restPoints: Float64Array;
  readonly bottomLdu: number;
  readonly trackColor: number | null;
}

export interface ITrackPiers {
  prepare(wants: ReadonlyArray<PierWant>): void;
  chosen(request: PierRequest): ReadonlyArray<PlacementPose> | null;
  piersFor(request: PierRequest): Promise<ReadonlyArray<PlacementPose>>;
  stop(): Promise<void>;
}

interface PierOffer {
  refId: number;
  settled: boolean;
  readonly ready: Promise<void>;
}

class PierOffers {
  private readonly byKey: Array<Map<number, Map<number, PierOffer>>> = [];

  get(key: number, heightPlates: number, trackColor: number): PierOffer | undefined {
    return this.byKey[key]?.get(heightPlates)?.get(trackColor);
  }

  set(key: number, heightPlates: number, trackColor: number, offer: PierOffer): void {
    const heights = (this.byKey[key] ??= new Map());
    let colors = heights.get(heightPlates);
    if (!colors) {
      colors = new Map();
      heights.set(heightPlates, colors);
    }
    colors.set(trackColor, offer);
  }

  drop(key: number, heightPlates: number, trackColor: number, offer: PierOffer): void {
    const colors = this.byKey[key]?.get(heightPlates);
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
  private waiting: PierOffer | null = null;
  private stopped = false;
  private importTurn: Promise<unknown> = Promise.resolve();
  private readonly unsettled = new Set<Promise<void>>();

  constructor(
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
  ) {}

  prepare(wants: ReadonlyArray<PierWant>): void {
    if (wants.length === 0 || this.stopped) return;
    this.untilSettled(
      this.kitList().then((kits) => {
        if (this.stopped) return;
        for (const want of wants) this.preparedOffer(kits, want);
      }),
    );
  }

  async stop(): Promise<void> {
    this.stopped = true;
    while (this.unsettled.size > 0) await Promise.all(this.unsettled);
  }

  chosen(request: PierRequest): ReadonlyArray<PlacementPose> | null {
    const kits = this.loadedKits;
    if (!kits) return null;
    this.takenCount = 0;
    this.waiting = null;
    let chosen: PlacementPose[] | null = null;
    const { pieces, ground } = request;
    if (ground) this.surround(kits, pieces, ground);
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p];
      if (!piece) continue;
      const pose = this.pierFor(kits, piece, request);
      if (this.waiting) return null;
      if (pose) (chosen ??= []).push(pose);
    }
    return chosen ?? NO_PIERS;
  }

  async piersFor(request: PierRequest): Promise<ReadonlyArray<PlacementPose>> {
    await this.kitList();
    for (;;) {
      const chosen = this.chosen(request);
      if (chosen) return chosen;
      const waiting = this.waiting;
      if (!waiting) return NO_PIERS;
      await waiting.ready;
    }
  }

  private pierFor(
    kits: ReadonlyArray<PierKit>,
    piece: PierPiece,
    request: PierRequest,
  ): PlacementPose | null {
    const height = heightOf(piece.bottomLdu);
    if (height === null) return null;
    const grounding = request.ground?.grounded ?? UNGROUNDED;
    const kit = this.sites.kitOf(kits, piece.heldAntiStuds);
    if (kit >= 0) {
      const offer = this.settledOffer(kits, kit, height, piece.trackColor, STUD_TOP);
      const pier = offer && this.pierOf(offer);
      const geometry = pier && this.geometryOf(pier);
      if (offer && pier && geometry && geometry.topLdu === piece.bottomLdu) {
        const { antiStuds, centreX, centreZ } = piece;
        const count = this.sites.rank(geometry, pier.box, antiStuds, centreX, centreZ, grounding);
        if (count > 0) return this.firstFitting(pier, offer.refId, count, piece, request.fits);
      }
      if (this.waiting) return null;
    }
    if (piece.restPoints.length === 0) return null;
    for (let k = 0; k < kits.length; k++) {
      const capped = kits[k];
      if (!capped || !flatPierStack(capped, height)) continue;
      const offer = this.settledOffer(kits, k, height, piece.trackColor, FLAT_TOP);
      if (this.waiting) return null;
      const pier = offer && this.pierOf(offer);
      if (!offer || !pier || pier.box.max[Y] !== piece.bottomLdu) continue;
      const { restPoints, centreX, centreZ } = piece;
      const count = this.sites.rankFlat(pier.box, restPoints, centreX, centreZ, grounding);
      const pose = this.firstFitting(pier, offer.refId, count, piece, request.fits);
      if (pose) return pose;
    }
    return null;
  }

  private surround(
    kits: ReadonlyArray<PierKit>,
    pieces: ReadonlyArray<PierPiece>,
    ground: PierGroundSource,
  ): void {
    let reach = 0;
    for (const kit of kits) reach = Math.max(reach, kit.footprint.wide * STUD_LDU);
    let minX = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    const cover = (x0: number, z0: number, x1: number, z1: number) => {
      minX = Math.min(minX, x0);
      minZ = Math.min(minZ, z0);
      maxX = Math.max(maxX, x1);
      maxZ = Math.max(maxZ, z1);
    };
    for (const piece of pieces) {
      const { antiStuds, restPoints } = piece;
      for (let i = 0; i + 1 < antiStuds.length; i += 2) {
        const x = (antiStuds[i] ?? 0) * STUD_LDU;
        const z = (antiStuds[i + 1] ?? 0) * STUD_LDU;
        cover(x, z, x + STUD_LDU, z + STUD_LDU);
      }
      for (let i = 0; i + 1 < restPoints.length; i += 2) {
        cover(
          restPoints[i] ?? 0,
          restPoints[i + 1] ?? 0,
          restPoints[i] ?? 0,
          restPoints[i + 1] ?? 0,
        );
      }
    }
    if (minX > maxX || minZ > maxZ) ground.around(0, 0, 0, 0);
    else ground.around(minX - reach, minZ - reach, maxX + reach, maxZ + reach);
  }

  private settledOffer(
    kits: ReadonlyArray<PierKit>,
    kit: number,
    height: number,
    trackColor: number | null,
    top: PierTop,
  ): PierOffer | null {
    const offer = this.offer(kits, kit, height, trackColor, top);
    if (offer.settled) return offer;
    this.waiting = offer;
    return null;
  }

  private pierOf(offer: PierOffer): Placeable | null {
    return offer.refId === NOT_PREPARED ? null : (this.catalog.placeables()[offer.refId] ?? null);
  }

  private firstFitting(
    pier: Placeable,
    refId: number,
    count: number,
    piece: PierPiece,
    fits: PierFits,
  ): PlacementPose | null {
    const sites = this.sites;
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

  private preparedOffer(kits: ReadonlyArray<PierKit>, want: PierWant): PierOffer | null {
    const height = heightOf(want.bottomLdu);
    if (height === null) return null;
    const kit = this.sites.kitOf(kits, want.heldAntiStuds);
    if (kit >= 0) return this.offer(kits, kit, height, want.trackColor, STUD_TOP);
    if (want.restPoints.length === 0) return null;
    const capped = kits.findIndex((candidate) => flatPierStack(candidate, height) !== null);
    return capped < 0 ? null : this.offer(kits, capped, height, want.trackColor, FLAT_TOP);
  }

  private offer(
    kits: ReadonlyArray<PierKit>,
    kit: number,
    height: number,
    trackColor: number | null,
    top: PierTop,
  ): PierOffer {
    const color = trackColor ?? NO_TRACK_COLOR;
    const key = kit * TOPS + top;
    const known = this.offers.get(key, height, color);
    if (known) return known;
    const chosenKit = kits[kit];
    const stack = !chosenKit
      ? null
      : top === FLAT_TOP
        ? flatPierStack(chosenKit, height)
        : pierStack(chosenKit, height);
    const colors = stack && pierColors(stack, trackColor);
    const file = chosenKit && stack && colors ? pierFile(chosenKit, stack, colors) : null;
    const offer: PierOffer = {
      refId: NOT_PREPARED,
      settled: file === null,
      ready:
        file === null
          ? Promise.resolve()
          : this.importedInTurn(file).then((refId) => {
              offer.refId = refId;
              offer.settled = true;
            }),
    };
    this.offers.set(key, height, color, offer);
    offer.ready.catch(() => this.offers.drop(key, height, color, offer));
    this.untilSettled(offer.ready);
    return offer;
  }

  private importedInTurn(file: PierFile): Promise<number> {
    const turn = this.importTurn.then(() => (this.stopped ? NOT_PREPARED : this.imported(file)));
    this.importTurn = turn.catch(() => undefined);
    return turn;
  }

  private untilSettled(work: Promise<unknown>): void {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    this.unsettled.add(settled);
    void settled.then(() => this.unsettled.delete(settled));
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
