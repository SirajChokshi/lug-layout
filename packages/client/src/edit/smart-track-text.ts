export const SMART_TRACK_DOES =
  "Lays a real crossing or switch where a drawn run meets laid track.";

export function smartTrackTurnedText(on: boolean): string {
  return on
    ? "Smart track on: a drawn run lays a real crossing or switch where it meets laid track"
    : "Smart track off: a drawn run stops where it meets laid track";
}
