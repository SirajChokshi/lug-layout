import { streetSides, type StreetSide } from "@brr/domain";
import type { GhostSideMarks, GhostStreetSide } from "@brr/render";
import type { Placeable } from "./placeable.ts";

const NO_CONNECTOR_MARKS: GhostSideMarks = {
  count: 0,
  x: new Float64Array(0),
  z: new Float64Array(0),
  outwardX: new Int8Array(0),
  outwardZ: new Int8Array(0),
  kind: new Uint8Array(0),
};

function streetMark(street: StreetSide): GhostStreetSide {
  const middle = (street.from + street.to) / 2;
  const acrossX = street.outwardX !== 0;
  return {
    x: acrossX ? street.line : middle,
    yLdu: street.topLdu,
    z: acrossX ? middle : street.line,
    outwardX: street.outwardX,
    outwardZ: street.outwardZ,
    halfLength: (street.to - street.from) / 2,
  };
}

export function withStreetMarks(
  placeable: Placeable,
  connectors: GhostSideMarks | null,
): GhostSideMarks {
  return {
    ...(connectors ?? NO_CONNECTOR_MARKS),
    streets: streetSides(placeable.road).map(streetMark),
  };
}
