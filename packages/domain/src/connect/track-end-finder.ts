import { POSE16_IDENTITY, ZETA16_COEFFICIENT_COUNT, pose16, zeta16, type Pose16 } from "@brr/math";
import {
  NO_EXCEPT,
  NetworkMates,
  WORLD_NETWORK_FRAME,
  latticeNetworkFrame,
  type NetworkHeldEnd,
  type NetworkPieceEnd,
  type TrackNetworkIndex,
} from "../track/track-network.ts";
import type { CandidatePoses, LatticePose, SnapWindow } from "./candidate-poses.ts";
import { SOURCE_SHADOW, STATUS_VERIFIED } from "./connector-table.ts";
import { checkPose } from "./lattice-frame.ts";
import type { PartNamingFinder } from "./mate-finder.ts";
import type { ProposalProgress } from "./proposal-progress.ts";
import { NO_SHAPE, type MateReport } from "./mate-report.ts";
import type { ModelConnectors } from "./model-connectors.ts";

const COEFFICIENTS = ZETA16_COEFFICIENT_COUNT;
const AT_THE_END: ReadonlyArray<NetworkPieceEnd> = [{ pose: POSE16_IDENTITY, risePlates: 0 }];
const PLACED_INTS = 5;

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
  private readonly owners = new Set<number>();
  private readonly placedAt = new Map<ModelConnectors, number[]>();
  private readonly heldEnds = new WeakMap<ModelConnectors, ReadonlyArray<NetworkHeldEnd>>();
  private readonly mated = new NetworkMates();
  private held: ModelConnectors | null = null;
  private heldBy: TrackNetworkIndex | null = null;

  constructor(private readonly network: TrackNetworkIndex) {}

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    const frame = latticeNetworkFrame(pose);
    if (!frame || model.trackEndCount === 0) return;
    for (let e = 0; e < model.trackEndCount; e++) {
      this.network.insert({
        owner,
        piece: e,
        instance: instanceOf(model, e),
        frame: WORLD_NETWORK_FRAME,
        yPlates: pose.yPlates + (model.trackYPlates[e] ?? 0),
        ownerFrame: frame,
        placement: endPose(model, e),
        ends: AT_THE_END,
      });
    }
    this.owners.add(owner);
    const placed = this.placedAt.get(model);
    if (placed) placed.push(owner, pose.x, pose.z, pose.yPlates, pose.rot);
    else this.placedAt.set(model, [owner, pose.x, pose.z, pose.yPlates, pose.rot]);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    if (!latticeNetworkFrame(pose) || model.trackEndCount === 0) return;
    this.unlist(model, owner, this.network.removeOwner(owner));
  }

  withdraw(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    if (!latticeNetworkFrame(pose) || model.trackEndCount === 0) return;
    this.unlist(model, owner, this.network.withdrawOwner(owner));
  }

  private unlist(model: ModelConnectors, owner: number, removed: number): void {
    if (removed !== model.trackEndCount) {
      throw new RangeError(`placement ${owner} has no placed track ends to remove`);
    }
    this.owners.delete(owner);
    const placed = this.placedAt.get(model) ?? [];
    for (let k = 0; k < placed.length; k += PLACED_INTS) {
      if (placed[k] === owner) placed.splice(k, PLACED_INTS);
    }
    if (placed.length === 0) this.placedAt.delete(model);
  }

  clear(): void {
    for (const owner of this.owners) this.network.removeOwner(owner);
    this.owners.clear();
    this.placedAt.clear();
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

  private placedOwner(model: ModelConnectors, pose: LatticePose): number {
    const placed = this.placedAt.get(model);
    if (!placed) return NO_EXCEPT;
    for (let k = 0; k < placed.length; k += PLACED_INTS) {
      if (
        placed[k + 1] === pose.x &&
        placed[k + 2] === pose.z &&
        placed[k + 3] === pose.yPlates &&
        placed[k + 4] === pose.rot
      ) {
        return placed[k] ?? NO_EXCEPT;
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
