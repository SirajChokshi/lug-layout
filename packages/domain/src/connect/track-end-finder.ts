import {
  POSE16_IDENTITY,
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  pose16,
  zeta16,
  type Pose16,
} from "@brr/math";
import {
  NO_EXCEPT,
  NetworkMates,
  WORLD_NETWORK_FRAME,
  latticeNetworkFrame,
  type NetworkHeldEnd,
  type NetworkMember,
  type NetworkPieceEnd,
  type TrackNetworkIndex,
} from "../track/track-network.ts";
import type { CandidatePoses, LatticePose, SnapWindow } from "./candidate-poses.ts";
import { SOURCE_SHADOW, STATUS_VERIFIED } from "./connector-table.ts";
import { checkPose } from "./lattice-frame.ts";
import type { PartNamingFinder } from "./mate-finder.ts";
import type { ProposalProgress } from "./proposal-progress.ts";
import { NO_SHAPE, type MateReport } from "./mate-report.ts";
import { WORLD_TRACK_RUN, type ModelConnectors } from "./model-connectors.ts";

const COEFFICIENTS = ZETA16_COEFFICIENT_COUNT;
const AT_THE_END: ReadonlyArray<NetworkPieceEnd> = [{ pose: POSE16_IDENTITY, risePlates: 0 }];
const FIRST_RUN_FRAME = 0x20000000;

function pieceEnds(model: ModelConnectors, k: number): ReadonlyArray<NetworkPieceEnd> {
  const pieces = model.trackPieces;
  const ends: NetworkPieceEnd[] = [];
  for (let at = pieces.endStart[k] ?? 0; at < (pieces.endStart[k + 1] ?? 0); at++) {
    const coefficients: bigint[] = [];
    for (let n = 0; n < COEFFICIENTS; n++) {
      coefficients.push(BigInt(pieces.position[at * COEFFICIENTS + n] ?? 0));
    }
    ends.push({ pose: pose16(zeta16(coefficients), pieces.heading[at] ?? 0), risePlates: 0 });
  }
  return ends;
}

type MemberRecord = { -readonly [K in keyof NetworkMember]: NetworkMember[K] };

interface MemberTemplate {
  readonly piece: number;
  readonly instance: number;
  readonly run: number;
  readonly yPlates: number;
  readonly placement: Pose16;
  readonly ends: ReadonlyArray<NetworkPieceEnd>;
}

interface Placement {
  readonly model: ModelConnectors;
  readonly firstRun: number;
  readonly members: ReadonlyArray<MemberRecord>;
  owner: number;
  x: number;
  z: number;
  yPlates: number;
  rot: number;
  frame: Pose16;
  previousLive: Placement | null;
  nextLive: Placement | null;
  previousOfModel: Placement | null;
  nextOfModel: Placement | null;
  nextSpare: Placement | null;
}

interface ModelPlacements {
  placed: Placement | null;
  spare: Placement | null;
}

function onNetworkLattice(pose: LatticePose): boolean {
  return pose.x % STUD_LDU === 0 && pose.z % STUD_LDU === 0;
}

function membersOf(model: ModelConnectors): number {
  return model.trackPieces.count > 0 ? model.trackPieces.count : model.trackEndCount;
}

function endPose(model: ModelConnectors, e: number): Pose16 {
  const coefficients: bigint[] = [];
  for (let k = 0; k < COEFFICIENTS; k++) {
    coefficients.push(BigInt(model.trackPosition[e * COEFFICIENTS + k] ?? 0));
  }
  return pose16(zeta16(coefficients), model.trackHeading[e] ?? 0);
}

function instanceOf(model: ModelConnectors, e: number): number {
  return (model.trackInstance[e] ?? -1) >>> 0;
}

function memberTemplates(model: ModelConnectors): ReadonlyArray<MemberTemplate> {
  const pieces = model.trackPieces;
  if (pieces.count > 0) {
    return Array.from({ length: pieces.count }, (_, k) => ({
      piece: k,
      instance: (pieces.instance[k] ?? -1) >>> 0,
      run: pieces.run[k] ?? WORLD_TRACK_RUN,
      yPlates: pieces.yPlates[k] ?? 0,
      placement: POSE16_IDENTITY,
      ends: pieceEnds(model, k),
    }));
  }
  return Array.from({ length: model.trackEndCount }, (_, e) => ({
    piece: e,
    instance: instanceOf(model, e),
    run: WORLD_TRACK_RUN,
    yPlates: model.trackYPlates[e] ?? 0,
    placement: endPose(model, e),
    ends: AT_THE_END,
  }));
}

function runsOf(model: ModelConnectors): number {
  return model.trackPieces.count > 0 ? model.trackPieces.runCount : 0;
}

function heldEndsOf(model: ModelConnectors): ReadonlyArray<NetworkHeldEnd> {
  const ends: NetworkHeldEnd[] = [];
  for (let e = 0; e < model.trackEndCount; e++) {
    ends.push({
      pose: endPose(model, e),
      yPlates: model.trackYPlates[e] ?? 0,
      instance: instanceOf(model, e),
    });
  }
  return ends;
}

export class TrackEndFinder implements PartNamingFinder {
  readonly namesPartnerParts = true;
  readonly proposesEveryPose = false;
  private readonly heldEnds = new WeakMap<ModelConnectors, ReadonlyArray<NetworkHeldEnd>>();
  private readonly mated = new NetworkMates();
  private held: ModelConnectors | null = null;
  private heldBy: TrackNetworkIndex | null = null;
  private nextRunFrame = FIRST_RUN_FRAME;
  private readonly templates = new WeakMap<ModelConnectors, ReadonlyArray<MemberTemplate>>();
  private firstLive: Placement | null = null;
  private byModel = new WeakMap<ModelConnectors, ModelPlacements>();

  constructor(private readonly network: TrackNetworkIndex) {}

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    if (!onNetworkLattice(pose) || membersOf(model) === 0) return;
    const placement = this.placementAt(model, pose, owner);
    const templates = this.templatesOf(model);
    for (let k = 0; k < placement.members.length; k++) {
      const member = placement.members[k];
      const template = templates[k];
      if (!member || !template) continue;
      member.owner = owner;
      member.yPlates = pose.yPlates + template.yPlates;
      member.ownerFrame = template.run === WORLD_TRACK_RUN ? placement.frame : POSE16_IDENTITY;
      this.network.insert(member);
    }
    this.enlist(placement);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    if (!onNetworkLattice(pose) || membersOf(model) === 0) return;
    this.unlist(model, owner, this.network.removeOwner(owner));
  }

  withdraw(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    if (!onNetworkLattice(pose) || membersOf(model) === 0) return;
    this.unlist(model, owner, this.network.withdrawOwner(owner));
  }

  private unlist(model: ModelConnectors, owner: number, removed: number): void {
    if (removed !== membersOf(model)) {
      throw new RangeError(`placement ${owner} has no placed track ends to remove`);
    }
    const mine = this.byModel.get(model);
    const placement = mine ? this.placedBy(mine, owner) : null;
    if (!mine || !placement) return;
    this.delist(mine, placement);
    placement.nextSpare = mine.spare;
    mine.spare = placement;
  }

  clear(): void {
    for (let placement = this.firstLive; placement; placement = placement.nextLive) {
      this.network.removeOwner(placement.owner);
    }
    this.firstLive = null;
    this.byModel = new WeakMap();
  }

  placedChanged(): void {}

  reach(): number {
    return 0;
  }

  pinModels(): void {}

  proposeOnLattice(
    model: ModelConnectors,
    window: SnapWindow,
    out: CandidatePoses,
    _progress: ProposalProgress,
    _slotBudget: number,
  ): boolean {
    this.propose(model, window, out);
    return true;
  }

  propose(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    checkPose(window);
    if (model.trackEndCount === 0) return;
    this.hold(model);
    this.network.propose(window, this.placedOwner(model, window), out);
  }

  count(model: ModelConnectors, pose: LatticePose): number {
    checkPose(pose);
    if (model.trackEndCount === 0) return 0;
    this.hold(model);
    return this.network.count(pose, this.placedOwner(model, pose));
  }

  mates(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    checkPose(pose);
    if (model.trackEndCount === 0) return;
    this.hold(model);
    const mated = this.mated;
    this.network.mates(pose, this.placedOwner(model, pose), mated);
    for (let k = 0; k < mated.count; k++) {
      out.push(
        mated.heldEnd[k] ?? 0,
        NO_SHAPE,
        0,
        NO_SHAPE,
        0,
        SOURCE_SHADOW,
        STATUS_VERIFIED,
        (mated.owner[k] ?? 0) | 0,
        (mated.heldInstance[k] ?? 0) | 0,
        (mated.instance[k] ?? 0) | 0,
        null,
      );
    }
  }

  joinsPart(
    model: ModelConnectors,
    pose: LatticePose,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    checkPose(pose);
    if (model.trackEndCount === 0) return false;
    this.hold(model);
    return this.network.joinsPart(
      pose,
      this.placedOwner(model, pose),
      instance >>> 0,
      partner >>> 0,
      partnerInstance >>> 0,
    );
  }

  private placementAt(model: ModelConnectors, pose: LatticePose, owner: number): Placement {
    const mine = this.placementsOf(model);
    const placement = this.takeSpare(mine, owner) ?? this.newPlacement(model, pose);
    placement.nextSpare = null;
    if (placement.x !== pose.x || placement.z !== pose.z || placement.rot !== pose.rot) {
      placement.frame = latticeNetworkFrame(pose) ?? placement.frame;
      placement.x = pose.x;
      placement.z = pose.z;
      placement.rot = pose.rot;
    }
    placement.owner = owner;
    placement.yPlates = pose.yPlates;
    return placement;
  }

  private takeSpare(mine: ModelPlacements, owner: number): Placement | null {
    let before: Placement | null = null;
    for (let spare = mine.spare; spare; spare = spare.nextSpare) {
      if (spare.owner === owner) {
        if (before) before.nextSpare = spare.nextSpare;
        else mine.spare = spare.nextSpare;
        return spare;
      }
      before = spare;
    }
    const newest = mine.spare;
    if (newest) mine.spare = newest.nextSpare;
    return newest;
  }

  private newPlacement(model: ModelConnectors, pose: LatticePose): Placement {
    const firstRun = this.nextRunFrame;
    this.nextRunFrame += runsOf(model);
    return {
      model,
      firstRun,
      members: this.templatesOf(model).map((template) => ({
        owner: 0,
        piece: template.piece,
        instance: template.instance,
        frame: template.run === WORLD_TRACK_RUN ? WORLD_NETWORK_FRAME : firstRun + template.run,
        yPlates: 0,
        ownerFrame: POSE16_IDENTITY,
        placement: template.placement,
        ends: template.ends,
      })),
      owner: 0,
      x: pose.x,
      z: pose.z,
      yPlates: pose.yPlates,
      rot: pose.rot,
      frame: latticeNetworkFrame(pose) ?? POSE16_IDENTITY,
      previousLive: null,
      nextLive: null,
      previousOfModel: null,
      nextOfModel: null,
      nextSpare: null,
    };
  }

  private placementsOf(model: ModelConnectors): ModelPlacements {
    const known = this.byModel.get(model);
    if (known) return known;
    const placements: ModelPlacements = { placed: null, spare: null };
    this.byModel.set(model, placements);
    return placements;
  }

  private templatesOf(model: ModelConnectors): ReadonlyArray<MemberTemplate> {
    const known = this.templates.get(model);
    if (known) return known;
    const templates = memberTemplates(model);
    this.templates.set(model, templates);
    return templates;
  }

  private enlist(placement: Placement): void {
    placement.previousLive = null;
    placement.nextLive = this.firstLive;
    if (this.firstLive) this.firstLive.previousLive = placement;
    this.firstLive = placement;
    const mine = this.placementsOf(placement.model);
    placement.previousOfModel = null;
    placement.nextOfModel = mine.placed;
    if (mine.placed) mine.placed.previousOfModel = placement;
    mine.placed = placement;
  }

  private delist(mine: ModelPlacements, placement: Placement): void {
    const { previousLive, nextLive, previousOfModel, nextOfModel } = placement;
    if (previousLive) previousLive.nextLive = nextLive;
    else this.firstLive = nextLive;
    if (nextLive) nextLive.previousLive = previousLive;
    if (previousOfModel) previousOfModel.nextOfModel = nextOfModel;
    else mine.placed = nextOfModel;
    if (nextOfModel) nextOfModel.previousOfModel = previousOfModel;
    placement.previousLive = null;
    placement.nextLive = null;
    placement.previousOfModel = null;
    placement.nextOfModel = null;
  }

  private placedBy(mine: ModelPlacements, owner: number): Placement | null {
    for (let placement = mine.placed; placement; placement = placement.nextOfModel) {
      if (placement.owner === owner) return placement;
    }
    return null;
  }

  private placedOwner(model: ModelConnectors, pose: LatticePose): number {
    const mine = this.byModel.get(model);
    for (let placement = mine?.placed ?? null; placement; placement = placement.nextOfModel) {
      if (
        placement.x === pose.x &&
        placement.z === pose.z &&
        placement.yPlates === pose.yPlates &&
        placement.rot === pose.rot
      ) {
        return placement.owner;
      }
    }
    return NO_EXCEPT;
  }

  private hold(model: ModelConnectors): void {
    const current = this.network.current;
    if (this.held === model && this.heldBy === current) return;
    let ends = this.heldEnds.get(model);
    if (!ends) {
      ends = heldEndsOf(model);
      this.heldEnds.set(model, ends);
    }
    this.network.hold(ends);
    this.held = model;
    this.heldBy = current;
  }
}
