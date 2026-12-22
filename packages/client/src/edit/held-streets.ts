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

export class HeldStreets {
  private readonly withConnectors = new WeakMap<GhostSideMarks, GhostSideMarks>();
  private readonly alone = new WeakMap<Placeable, GhostSideMarks>();

  of(placeable: Placeable, connectors: GhostSideMarks | null): GhostSideMarks {
    const known = connectors ? this.withConnectors.get(connectors) : this.alone.get(placeable);
    if (known) return known;
    const streets = streetSides(placeable.road).map(streetMark);
    const marks = { ...(connectors ?? NO_CONNECTOR_MARKS), streets };
    if (connectors) this.withConnectors.set(connectors, marks);
    else this.alone.set(placeable, marks);
    return marks;
  }
}
