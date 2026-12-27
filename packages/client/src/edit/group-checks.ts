import type { LatticePose } from "@brr/domain";
import type { Pose16 } from "@brr/math";

export interface CheckedGroup {
  readonly models: ReadonlyArray<object>;
  readonly pieces: ReadonlyArray<object>;
  readonly exempt: ReadonlySet<object>;
}

export interface CheckedTargets {
  readonly modelPoses: ReadonlyArray<LatticePose>;
  readonly piecePoses: ReadonlyArray<Pose16>;
}

type Mark = object | number;

function samePlace(a: LatticePose, b: LatticePose): boolean {
  return a.x === b.x && a.z === b.z && a.yPlates === b.yPlates && a.rot === b.rot;
}

function sameTrackPlace(a: Pose16, b: Pose16): boolean {
  return (
    a.heading === b.heading && a.position.every((coordinate, k) => coordinate === b.position[k])
  );
}

function sameAll<T>(
  a: ReadonlyArray<T>,
  b: ReadonlyArray<T>,
  same: (one: T, other: T) => boolean,
): boolean {
  return a.length === b.length && a.every((one, k) => same(one, b[k] as T));
}

function sameMembers(a: ReadonlySet<object>, b: ReadonlySet<object>): boolean {
  if (a.size !== b.size) return false;
  for (const member of a) if (!b.has(member)) return false;
  return true;
}

export class GroupCheck<Refusal> {
  readonly modelRests: boolean[] = [];
  clearPieces = 0;
  private readonly models: ReadonlyArray<object>;
  private readonly pieces: ReadonlyArray<object>;
  private readonly exempt: ReadonlySet<object>;
  private found: { readonly refusal: Refusal | null } | null = null;

  constructor(
    group: CheckedGroup,
    private readonly targets: CheckedTargets,
  ) {
    this.models = group.models;
    this.pieces = group.pieces;
    this.exempt = new Set(group.exempt);
  }

  covers(group: CheckedGroup, targets: CheckedTargets): boolean {
    return (
      group.models === this.models &&
      group.pieces === this.pieces &&
      sameAll(targets.modelPoses, this.targets.modelPoses, samePlace) &&
      sameAll(targets.piecePoses, this.targets.piecePoses, sameTrackPlace) &&
      sameMembers(group.exempt, this.exempt)
    );
  }

  get verdict(): { readonly refusal: Refusal | null } | null {
    return this.found;
  }

  finish(refusal: Refusal | null): void {
    this.found = { refusal };
  }
}

export class GroupChecks<Refusal> {
  private marks: ReadonlyArray<Mark> = [];
  private checks: Array<GroupCheck<Refusal>> = [];

  resume(
    marks: ReadonlyArray<Mark>,
    group: CheckedGroup,
    targets: CheckedTargets,
  ): GroupCheck<Refusal> {
    if (!sameAll(marks, this.marks, Object.is)) this.checks = [];
    this.marks = marks;
    const known = this.checks.find((check) => check.covers(group, targets));
    if (known) return known;
    const check = new GroupCheck<Refusal>(group, targets);
    this.checks.push(check);
    return check;
  }
}
