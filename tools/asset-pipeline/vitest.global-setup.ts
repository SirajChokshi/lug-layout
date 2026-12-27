import { env } from "node:process";
import { buildTrackGeometry } from "./src/track/native-track.ts";

export function setup(): void {
  if (env["SKIP_TRACK_GEOMETRY_BUILD"] !== "1") buildTrackGeometry();
}
