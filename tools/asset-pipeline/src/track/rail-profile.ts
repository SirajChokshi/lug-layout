import type { LdrawLibrary } from "../ldraw/library.ts";
import { memoized, nativeTrack, rootsOf } from "./native-track.ts";

type PartAxis = "x" | "z";

interface WrittenInterval {
  readonly from: string;
  readonly to: string;
}

export interface RailSection {
  readonly x: string;
  readonly z: string;
  readonly across: PartAxis;
}

export interface RailProfile {
  readonly part: string;
  readonly section: RailSection;
  readonly railTopY: string;
  readonly railHeads: ReadonlyArray<WrittenInterval>;
  readonly railCentreSpacingLdu: string;
  readonly innerGaugeLdu: string;
  readonly innerGaugeMm: string;
  readonly railHeadWidthLdu: string;
  readonly trackWidthLdu: string;
  readonly railTopAboveUndersideLdu: string;
}

interface NativeProfile {
  readonly part: string;
  readonly profile: RailProfile | null;
}

interface Measured {
  readonly profile: RailProfile | null;
}

const profilesByLibrary = new WeakMap<LdrawLibrary, Map<string, Measured>>();

export function railProfile(native: RailProfile): RailProfile {
  return {
    part: native.part,
    section: { x: native.section.x, z: native.section.z, across: native.section.across },
    railTopY: native.railTopY,
    railHeads: native.railHeads.map((head) => ({ from: head.from, to: head.to })),
    railCentreSpacingLdu: native.railCentreSpacingLdu,
    innerGaugeLdu: native.innerGaugeLdu,
    innerGaugeMm: native.innerGaugeMm,
    railHeadWidthLdu: native.railHeadWidthLdu,
    trackWidthLdu: native.trackWidthLdu,
    railTopAboveUndersideLdu: native.railTopAboveUndersideLdu,
  };
}

export function rememberRailProfiles(
  library: LdrawLibrary,
  parts: ReadonlyArray<string>,
  profiles: ReadonlyArray<RailProfile>,
): void {
  for (const part of parts) {
    const profile = profiles.find((found) => found.part === part) ?? null;
    memoized(profilesByLibrary, library, part, () => ({ profile }));
  }
}

export function measureRailProfile(library: LdrawLibrary, part: string): RailProfile | null {
  return memoized(profilesByLibrary, library, part, () => {
    const [row] = nativeTrack({
      op: "rail-profiles",
      roots: rootsOf(library),
      parts: [part],
    }) as NativeProfile[];
    return { profile: row?.profile ? railProfile(row.profile) : null };
  }).profile;
}
