import {
  CANDIDATE_GAP,
  CANDIDATE_HEADING,
  CANDIDATE_HEIGHT,
  CANDIDATE_POSITION,
  CANDIDATE_WORDS,
  CONNECTOR_GROUP,
  CONNECTOR_HEADING,
  CONNECTOR_HEIGHT,
  CONNECTOR_KIND,
  CONNECTOR_POSITION,
  CONNECTOR_WORDS,
  NO_TARGET,
  type LayoutKernel,
  type SnapAim,
} from "@brr/domain";
import {
  PLATE_SIXTEENTHS,
  SIXTEENTHS_PER_LDU,
  STUD_SIXTEENTHS,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  pose16,
  zeta16,
  type Pose16,
} from "@brr/math";
import { inject, injectable } from "inversify";
import type { ILayoutKernelInstaller } from "../layout/layout-kernel-installer.ts";
import { LAYOUT_KERNEL_INSTALLER } from "../tokens.ts";

const TRACK_END_KIND = "track.end";
export type SnapLattice = "track" | "quarter-turn";

export interface SnapEnd {
  readonly pose: Pose16;
  readonly yPlates: number;
}

export interface SnapWorld {
  readonly version: number;
  forEachPlacedEnds(visit: (placement: number, ends: ReadonlyArray<SnapEnd>) => void): void;
}

export class HeldConnectors {
  constructor(
    readonly lattice: SnapLattice,
    readonly ends: ReadonlyArray<SnapEnd>,
  ) {}
}

export interface LatticeSpot {
  x: number;
  z: number;
  yPlates: number;
  rot: number;
}

export interface ConnectorAim extends Pick<SnapAim, "targetPlacement" | "target" | "screen"> {
  xLdu: number;
  zLdu: number;
  yPlates: number;
  heading: number;
  anchor: number;
  reachLdu: number;
  behindLdu: number;
  risePlates: number;
}

export interface IConnectorSnap {
  aim(world: SnapWorld, held: HeldConnectors, aim: ConnectorAim): number;
  synced(world: SnapWorld, held: HeldConnectors): LayoutKernel | null;
  candidates(): Int32Array;
}

const NO_CANDIDATES = new Int32Array(0);
const QUARTER_TURN_HEADINGS = ZETA16_ORDER / 4;
const LATTICE_X = 0;
const LATTICE_Z = ZETA16_COEFFICIENT_COUNT / 2;
const UNLIMITED_SIXTEENTHS = 2 ** 30 - 1;

function writeEnd(words: Int32Array, at: number, kind: number, end: SnapEnd): void {
  words[at + CONNECTOR_KIND] = kind;
  words[at + CONNECTOR_GROUP] = 0;
  words[at + CONNECTOR_HEADING] = end.pose.heading;
  words[at + CONNECTOR_HEIGHT] = end.yPlates * PLATE_SIXTEENTHS;
  for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) {
    words[at + CONNECTOR_POSITION + k] = Number(end.pose.position[k] ?? 0n) * STUD_SIXTEENTHS;
  }
}

export function candidateYPlates(words: Int32Array, index: number): number {
  return (words[index * CANDIDATE_WORDS + CANDIDATE_HEIGHT] ?? 0) / PLATE_SIXTEENTHS;
}

export function candidatePose16(words: Int32Array, index: number): Pose16 | null {
  const at = index * CANDIDATE_WORDS;
  const studs: bigint[] = [];
  for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) {
    const sixteenths = words[at + CANDIDATE_POSITION + k] ?? 0;
    if (sixteenths % STUD_SIXTEENTHS !== 0) return null;
    studs.push(BigInt(sixteenths / STUD_SIXTEENTHS));
  }
  return pose16(zeta16(studs), words[at + CANDIDATE_HEADING] ?? 0);
}

export function writeCandidateLatticePose(
  words: Int32Array,
  index: number,
  out: LatticeSpot,
): boolean {
  const at = index * CANDIDATE_WORDS;
  const heading = words[at + CANDIDATE_HEADING] ?? 0;
  const height = words[at + CANDIDATE_HEIGHT] ?? 0;
  const x = words[at + CANDIDATE_POSITION + LATTICE_X] ?? 0;
  const z = words[at + CANDIDATE_POSITION + LATTICE_Z] ?? 0;
  if (
    heading % QUARTER_TURN_HEADINGS !== 0 ||
    height % PLATE_SIXTEENTHS !== 0 ||
    x % SIXTEENTHS_PER_LDU !== 0 ||
    z % SIXTEENTHS_PER_LDU !== 0
  ) {
    return false;
  }
  for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) {
    if (k !== LATTICE_X && k !== LATTICE_Z && (words[at + CANDIDATE_POSITION + k] ?? 0) !== 0) {
      return false;
    }
  }
  out.x = x / SIXTEENTHS_PER_LDU;
  out.z = z / SIXTEENTHS_PER_LDU;
  out.yPlates = height / PLATE_SIXTEENTHS;
  out.rot = ((ZETA16_ORDER - heading) / QUARTER_TURN_HEADINGS) % 4;
  return true;
}

export function sameCandidate(
  words: Int32Array,
  index: number,
  kept: Int32Array,
  keptIndex: number,
): boolean {
  const at = index * CANDIDATE_WORDS;
  const keptAt = keptIndex * CANDIDATE_WORDS;
  for (let w = 0; w < CANDIDATE_WORDS; w++) {
    if (w !== CANDIDATE_GAP && words[at + w] !== kept[keptAt + w]) return false;
  }
  return true;
}

export function keepCandidate(
  words: Int32Array,
  index: number,
  kept: Int32Array,
  keptIndex: number,
): void {
  const at = index * CANDIDATE_WORDS;
  kept.set(words.subarray(at, at + CANDIDATE_WORDS), keptIndex * CANDIDATE_WORDS);
}

@injectable()
export class ConnectorSnap implements IConnectorSnap {
  private kernel: LayoutKernel | null = null;
  private endKind = -1;
  private readonly lattices = new Map<SnapLattice, number | null>();
  private world: SnapWorld | null = null;
  private worldVersion = -1;
  private held: HeldConnectors | null = null;
  private readonly staged: SnapAim = {
    xSixteenths: 0,
    zSixteenths: 0,
    heightSixteenths: 0,
    heading: 0,
    anchor: 0,
    reachSixteenths: 0,
    behindSixteenths: 0,
    riseSixteenths: 0,
    targetPlacement: NO_TARGET,
    target: NO_TARGET,
    screen: null,
  };

  constructor(
    @inject(LAYOUT_KERNEL_INSTALLER)
    private readonly installer: Pick<ILayoutKernelInstaller, "kernel">,
  ) {}

  aim(world: SnapWorld, held: HeldConnectors, aim: ConnectorAim): number {
    const kernel = this.synced(world, held);
    if (!kernel) return 0;
    const staged = this.staged;
    staged.xSixteenths = aim.xLdu * SIXTEENTHS_PER_LDU;
    staged.zSixteenths = aim.zLdu * SIXTEENTHS_PER_LDU;
    staged.heightSixteenths = aim.yPlates * PLATE_SIXTEENTHS;
    staged.heading = aim.heading;
    staged.anchor = aim.anchor;
    staged.reachSixteenths = Math.min(
      Math.ceil(aim.reachLdu * SIXTEENTHS_PER_LDU),
      UNLIMITED_SIXTEENTHS,
    );
    staged.behindSixteenths = Math.min(
      Math.ceil(aim.behindLdu * SIXTEENTHS_PER_LDU),
      UNLIMITED_SIXTEENTHS,
    );
    staged.riseSixteenths = Math.min(
      Math.ceil(aim.risePlates * PLATE_SIXTEENTHS),
      UNLIMITED_SIXTEENTHS,
    );
    staged.targetPlacement = aim.targetPlacement;
    staged.target = aim.target;
    staged.screen = aim.screen;
    return kernel.snap(staged);
  }

  synced(world: SnapWorld, held: HeldConnectors): LayoutKernel | null {
    const kernel = this.ready();
    if (!kernel) return null;
    if (world !== this.world || world.version !== this.worldVersion) {
      kernel.clearConnectors();
      world.forEachPlacedEnds(this.placeEnds);
      this.world = world;
      this.worldVersion = world.version;
    }
    if (held !== this.held) {
      const lattice = this.latticeOf(kernel, held.lattice);
      if (lattice === null) return null;
      const words = kernel.connectorWords(held.ends.length);
      for (let e = 0; e < held.ends.length; e++) {
        const end = held.ends[e];
        if (end) writeEnd(words, e * CONNECTOR_WORDS, this.endKind, end);
      }
      kernel.hold(lattice, held.ends.length);
      this.held = held;
    }
    return kernel;
  }

  candidates(): Int32Array {
    return this.kernel?.candidates() ?? NO_CANDIDATES;
  }

  private ready(): LayoutKernel | null {
    const kernel = this.installer.kernel;
    if (kernel !== this.kernel) {
      this.kernel = kernel;
      this.endKind = kernel?.kind(TRACK_END_KIND) ?? -1;
      this.lattices.clear();
      this.world = null;
      this.held = null;
    }
    return kernel && this.endKind >= 0 ? kernel : null;
  }

  private readonly placeEnds = (placement: number, ends: ReadonlyArray<SnapEnd>): void => {
    const kernel = this.kernel;
    if (!kernel) return;
    const words = kernel.connectorWords(ends.length);
    for (let e = 0; e < ends.length; e++) {
      const end = ends[e];
      if (end) writeEnd(words, e * CONNECTOR_WORDS, this.endKind, end);
    }
    kernel.place(placement, ends.length);
  };

  private latticeOf(kernel: LayoutKernel, name: SnapLattice): number | null {
    const known = this.lattices.get(name);
    if (known !== undefined) return known;
    const found = kernel.lattice(name);
    this.lattices.set(name, found);
    return found;
  }
}
