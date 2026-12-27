import { isLatticePose, isPlacementPose, type Pose16 } from "@brr/math";
import { LABEL_MAX_LENGTH } from "@brr/schema/world";

export interface LaidPieceRef {
  readonly kind: "laid";
  readonly piece: number;
  readonly placement: Pose16;
  readonly yPlates: number;
}

export interface CarrierPose {
  readonly refId: number;
  readonly colorId: number;
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

interface CarriedPieceRef {
  readonly kind: "carried";
  readonly carrier: CarrierPose;
  readonly piece: number;
}

export type TrackPieceRef = LaidPieceRef | CarriedPieceRef;

export interface ConsistAnchor {
  readonly track: TrackPieceRef;
  readonly route: number;
  readonly reversed: boolean;
  readonly offsetLdu: number;
}

export interface CoupledVehicle {
  readonly refId: number;
  readonly colorId: number;
  readonly reversed: boolean;
  readonly strictConnections?: true;
}

export interface ConsistPose {
  readonly refId: number;
  readonly colorId: number;
  readonly leadReversed: boolean;
  readonly strictConnections?: true;
  readonly name?: string;
  readonly anchor: ConsistAnchor;
  readonly coupled: ReadonlyArray<CoupledVehicle>;
}

export function consistMembers(pose: ConsistPose): ReadonlyArray<CoupledVehicle> {
  return [
    {
      refId: pose.refId,
      colorId: pose.colorId,
      reversed: pose.leadReversed,
      ...(pose.strictConnections ? { strictConnections: true as const } : {}),
    },
    ...pose.coupled,
  ];
}

export function consistOf(
  members: ReadonlyArray<CoupledVehicle>,
  anchor: ConsistAnchor,
  name?: string,
): ConsistPose {
  const [lead, ...coupled] = members;
  if (!lead) throw new RangeError("a consist holds at least one vehicle");
  return {
    refId: lead.refId,
    colorId: lead.colorId,
    leadReversed: lead.reversed,
    ...(lead.strictConnections ? { strictConnections: true as const } : {}),
    ...(name === undefined ? {} : { name }),
    anchor,
    coupled,
  };
}

export function namedConsist(pose: ConsistPose, name: string): ConsistPose {
  const { name: _, ...unnamed } = pose;
  const kept = name.trim();
  if (kept.length > LABEL_MAX_LENGTH) return pose;
  return kept.length === 0 ? unnamed : { ...unnamed, name: kept };
}

export function onlyRenamed(from: ConsistPose, to: ConsistPose): boolean {
  return (
    from.name !== to.name &&
    from.refId === to.refId &&
    from.colorId === to.colorId &&
    from.leadReversed === to.leadReversed &&
    from.strictConnections === to.strictConnections &&
    from.anchor === to.anchor &&
    from.coupled === to.coupled
  );
}

export function turnedRound(members: ReadonlyArray<CoupledVehicle>): ReadonlyArray<CoupledVehicle> {
  return members.toReversed().map((member) => ({ ...member, reversed: !member.reversed }));
}

export function memberTurned(
  members: ReadonlyArray<CoupledVehicle>,
  index: number,
): ReadonlyArray<CoupledVehicle> {
  return members.map((member, at) =>
    at === index ? { ...member, reversed: !member.reversed } : member,
  );
}

export function membersSwapped(
  members: ReadonlyArray<CoupledVehicle>,
  first: number,
  second: number,
): ReadonlyArray<CoupledVehicle> {
  const a = members[first];
  const b = members[second];
  if (!a || !b)
    throw new RangeError(`a consist of ${members.length} has no vehicle ${first} or ${second}`);
  return members.map((member, at) => (at === first ? b : at === second ? a : member));
}

export class ConsistHandle {
  live = true;

  constructor(public pose: ConsistPose) {}
}

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function pieceProblem(track: TrackPieceRef): string | null {
  switch (track.kind) {
    case "laid":
      if (!isCount(track.piece)) return "its track piece is not a catalog index";
      if (!isLatticePose(0, 0, track.yPlates)) return "its track height is outside int16 plates";
      return null;
    case "carried": {
      const { carrier } = track;
      if (!isCount(track.piece)) return "its track piece is not an index into its model";
      if (!isCount(carrier.refId) || !isCount(carrier.colorId)) {
        return "the model carrying its track has no catalog ref";
      }
      if (!isPlacementPose(carrier.x, carrier.z, carrier.yPlates, carrier.rot)) {
        return "the model carrying its track is not at a lattice pose";
      }
      return null;
    }
    default: {
      const unhandled: never = track;
      throw new Error(`unhandled track piece ref ${String(unhandled)}`);
    }
  }
}

export function consistPoseProblem(pose: ConsistPose): string | null {
  const { anchor } = pose;
  if (!isCount(pose.refId) || !isCount(pose.colorId)) return "its catalog ref is not an index";
  if (pose.coupled.some(({ refId, colorId }) => !isCount(refId) || !isCount(colorId))) {
    return "a vehicle coupled to it has no catalog ref";
  }
  if (!isCount(anchor.route)) return "its route is not an index";
  if (!isCount(anchor.offsetLdu)) return "its offset along the route is not a whole LDU";
  return pieceProblem(anchor.track);
}

export function sameCarrier(a: CarrierPose, b: CarrierPose): boolean {
  return (
    a.refId === b.refId &&
    a.colorId === b.colorId &&
    a.x === b.x &&
    a.z === b.z &&
    a.yPlates === b.yPlates &&
    a.rot === b.rot
  );
}

export class ConsistLayout {
  private readonly held: ConsistHandle[] = [];

  get size(): number {
    return this.held.length;
  }

  consists(): ReadonlyArray<ConsistHandle> {
    return this.held;
  }

  add(pose: ConsistPose, at: number = this.held.length): ConsistHandle {
    const problem = consistPoseProblem(pose);
    if (problem) throw new RangeError(`a consist can't stand there: ${problem}`);
    const handle = new ConsistHandle(pose);
    this.held.splice(at, 0, handle);
    return handle;
  }

  remove(handle: ConsistHandle): number {
    const index = this.held.indexOf(handle);
    if (index < 0 || !handle.live) throw new Error("the consist is not in this layout");
    this.held.splice(index, 1);
    handle.live = false;
    return index;
  }
}
