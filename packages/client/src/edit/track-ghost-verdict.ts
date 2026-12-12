import type { GhostVerdict } from "@brr/render";
import type { TrackView } from "./track-edit-session.ts";

const REFUSED_PIECE: GhostVerdict = { tone: "refused", hit: null, blockers: [], precise: false };
const WARNED_PIECE: GhostVerdict = { tone: "warns", hit: null, blockers: [], precise: false };

export function heldTrackVerdict(track: TrackView | null): GhostVerdict | null {
  const held = track?.held ?? null;
  if (track === null || held === null) return null;
  if (held.blocked !== null) return REFUSED_PIECE;
  const cautioned = track.overhangs > 0 || track.seams > 0 || held.offJointStuds !== null;
  return cautioned ? WARNED_PIECE : null;
}
