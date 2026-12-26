import { STUD_LDU } from "@brr/math";
import type { TrackRoom } from "./track-drawing.ts";

function studPair(wide: number, deep: number): string {
  return `${Math.round(wide / STUD_LDU)} × ${Math.round(deep / STUD_LDU)}`;
}

function tableName({ tableWideLdu, tableDeepLdu, tables }: TrackRoom): string {
  const size = studPair(tableWideLdu, tableDeepLdu);
  return tables === 1 ? `the ${size}-stud table` : `the tables (${size} studs together)`;
}

function roomFitText(room: TrackRoom): string | null {
  switch (room.fit) {
    case "fits":
      return `fits on ${tableName(room)}`;
    case "offHere":
      return `fits on ${tableName(room)} if you move it in`;
    case "turned":
      return `fits on ${tableName(room)} only after a turn`;
    case "tooBig":
      return `too big for ${tableName(room)}`;
    case "unplanned":
      return null;
    default: {
      const unhandled: never = room.fit;
      throw new Error(`unhandled track room ${String(unhandled)}`);
    }
  }
}

export function trackRoomText(room: TrackRoom): string | null {
  const fit = roomFitText(room);
  const sized = !room.labelled && (room.pieces > 1 || room.branching || fit !== null);
  const takes = sized ? `takes ${studPair(room.wideLdu, room.deepLdu)} studs` : null;
  const joiner = room.fit === "tooBig" ? ", " : " and ";
  return takes !== null && fit !== null ? `${takes}${joiner}${fit}` : (takes ?? fit);
}

export function trackRoomWarns(room: TrackRoom): boolean {
  return room.fit !== "fits" && room.fit !== "unplanned";
}
