import { SIXTEENTHS_PER_LDU } from "@brr/math";
import { describe, expect, it } from "vitest";
import type { LatticePose } from "./candidate-poses.ts";
import {
  AXIS_NEG_X,
  AXIS_POS_X,
  ConnectorTable,
  GENDER_FEMALE,
  GENDER_MALE,
  SOURCE_SHADOW,
  STATUS_VERIFIED,
} from "./connector-table.ts";
import {
  BridgeShafts,
  HoleBridgeReport,
  HoleBridges,
  NO_SHAFT,
  ROTATION_INTS,
  shaftOf,
} from "./hole-bridges.ts";
import { SnapMating } from "./mating.ts";
import { ModelConnectors } from "./model-connectors.ts";
import {
  CAP_ROOT,
  SECTION_AXLE,
  SECTION_FLARE_JOINS_NEXT,
  SECTION_FLARE_JOINS_PREVIOUS,
  SECTION_ROUND,
  SnapShapes,
} from "./snap-shapes.ts";

type Section = readonly [code: number, size: number, length: number];
type Face = readonly [shape: number, gender: number, x: number, axis: number];

const HOLE_Y = 14;
const HOLE_Z = 10;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const AT_ORIGIN: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const BORE: ReadonlyArray<Section> = [
  [SECTION_ROUND, 8, 2],
  [SECTION_ROUND, 6, 16],
  [SECTION_ROUND, 8, 2],
];
const HALF_PIN: ReadonlyArray<Section> = [
  [SECTION_ROUND, 8, 2],
  [SECTION_ROUND, 6, 16],
  [SECTION_FLARE_JOINS_PREVIOUS, 6.25, 2],
];
const WHOLE_PIN: ReadonlyArray<Section> = [
  [SECTION_FLARE_JOINS_NEXT, 6.25, 2],
  [SECTION_ROUND, 6, 16],
  [SECTION_ROUND, 8, 4],
  [SECTION_ROUND, 6, 16],
  [SECTION_FLARE_JOINS_PREVIOUS, 6.25, 2],
];

function shape(shapes: SnapShapes, caps: number, slide: boolean, sections: ReadonlyArray<Section>) {
  return shapes.intern(
    caps,
    slide,
    sections.map(([code]) => code),
    sections.map(([, size]) => size),
    sections.map(([, , length]) => length),
  );
}

function table(faces: ReadonlyArray<Face>, y = 0, z = 0): ConnectorTable {
  const count = faces.length;
  return new ConnectorTable(
    Uint16Array.from(faces, ([s]) => s),
    Uint8Array.from(faces, ([, gender]) => gender),
    new Uint8Array(count).fill(SOURCE_SHADOW),
    new Uint8Array(count).fill(STATUS_VERIFIED),
    Int32Array.from(faces.flatMap(([, , x]) => [x, y, z].map((ldu) => ldu * SIXTEENTHS_PER_LDU))),
    Int8Array.from(faces, ([, , , axis]) => axis),
    new Float64Array(count * 3),
    new Uint16Array(count),
    new Float64Array(count * 3),
    [],
  );
}

function setup() {
  const shapes = new SnapShapes();
  const mating = new SnapMating(shapes);
  const hole = shape(shapes, 0, true, BORE);
  const halfPin = shape(shapes, CAP_ROOT, false, HALF_PIN);
  const wholePin = shape(shapes, 0, true, WHOLE_PIN);
  const axle = shape(shapes, 0, true, [[SECTION_AXLE, 6, 40]]);
  const wide = shape(shapes, 0, true, [[SECTION_ROUND, 8, 40]]);
  const frictionFaces: ReadonlyArray<Face> = [
    [halfPin, GENDER_MALE, 0, AXIS_POS_X],
    [halfPin, GENDER_MALE, 0, AXIS_NEG_X],
    [wholePin, GENDER_MALE, -20, AXIS_POS_X],
    [wholePin, GENDER_MALE, 20, AXIS_NEG_X],
  ];
  const shaft = (faces: ReadonlyArray<Face>) => {
    const part = table(faces);
    const found = shaftOf(part, shapes);
    if (!found) throw new Error("not a shaft");
    return { table: part, shaft: found };
  };
  const model = (part: ConnectorTable) =>
    ModelConnectors.fromParts(
      [part],
      { count: 1, partIndex: [0], matrices: Float64Array.from(IDENTITY) },
      mating,
    );
  return {
    bridges: new HoleBridges(mating),
    west: model(
      table(
        [
          [hole, GENDER_FEMALE, -20, AXIS_NEG_X],
          [hole, GENDER_FEMALE, 0, AXIS_POS_X],
        ],
        HOLE_Y,
        HOLE_Z,
      ),
    ),
    east: model(
      table(
        [
          [hole, GENDER_FEMALE, 0, AXIS_NEG_X],
          [hole, GENDER_FEMALE, 20, AXIS_POS_X],
        ],
        HOLE_Y,
        HOLE_Z,
      ),
    ),
    seatedPin: model(table(frictionFaces, HOLE_Y, HOLE_Z)),
    friction: shaft(frictionFaces),
    axle: shaft([
      [axle, GENDER_MALE, -20, AXIS_POS_X],
      [axle, GENDER_MALE, 20, AXIS_NEG_X],
    ]),
    wide: shaft([
      [wide, GENDER_MALE, -20, AXIS_POS_X],
      [wide, GENDER_MALE, 20, AXIS_NEG_X],
    ]),
  };
}

function reported(bridges: HoleBridges, model: ModelConnectors, pose: LatticePose) {
  const report = new HoleBridgeReport();
  bridges.report(model, pose, report);
  return Array.from({ length: report.count }, (_, b) => ({
    shaft: report.shaft[b],
    pin: Array.from(report.pin.subarray(b * 3, b * 3 + 3)),
    rotation: Array.from(report.rotation.subarray(b * ROTATION_INTS, (b + 1) * ROTATION_INTS)),
  }));
}

describe("bridging a held model's empty pin holes to a placed model's", () => {
  it("bridges a flush pair of facing holes with the pin that fits both, its collar at the seam, and not before any shaft is known", () => {
    const { bridges, west, east, friction } = setup();
    bridges.insert(west, AT_ORIGIN, 1);
    const unknown = bridges.count(east, AT_ORIGIN);
    bridges.useShafts(new BridgeShafts([friction]));

    expect({
      unknown,
      count: bridges.count(east, AT_ORIGIN),
      report: reported(bridges, east, AT_ORIGIN),
    }).toEqual({
      unknown: 0,
      count: 1,
      report: [
        {
          shaft: 0,
          pin: [0, HOLE_Y * SIXTEENTHS_PER_LDU, HOLE_Z * SIXTEENTHS_PER_LDU],
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        },
      ],
    });
  });

  it.each([
    { what: "one LDU off the holes' line", pose: { ...AT_ORIGIN, z: 1 } },
    { what: "one LDU back from the seam, which the pin can't span", pose: { ...AT_ORIGIN, x: 1 } },
    { what: "turned so its holes face away", pose: { ...AT_ORIGIN, x: 20, rot: 2 } },
  ])("finds and reports nothing $what", ({ pose }) => {
    const { bridges, west, east, friction } = setup();
    bridges.insert(west, AT_ORIGIN, 1);
    bridges.useShafts(new BridgeShafts([friction]));

    expect({ count: bridges.count(east, pose), report: reported(bridges, east, pose) }).toEqual({
      count: 0,
      report: [],
    });
  });

  it("never bridges into a hole a placed pin already fills, nor to a placement the search stands aside", () => {
    const { bridges, west, east, seatedPin, friction } = setup();
    bridges.insert(west, AT_ORIGIN, 1);
    bridges.useShafts(new BridgeShafts([friction]));
    const aside = bridges.count(east, AT_ORIGIN, (owner) => owner === 1);
    bridges.insert(seatedPin, AT_ORIGIN, 2);
    const filled = bridges.count(east, AT_ORIGIN);
    bridges.remove(2);

    expect({ aside, filled, emptied: bridges.count(east, AT_ORIGIN) }).toEqual({
      aside: 0,
      filled: 0,
      emptied: 1,
    });
  });

  it("chooses a shaft that grips both holes over one that doesn't, and reports flush holes no shaft fits", () => {
    const { bridges, west, east, friction, axle, wide } = setup();
    bridges.insert(west, AT_ORIGIN, 1);
    bridges.useShafts(new BridgeShafts([axle, wide, friction]));
    const gripping = reported(bridges, east, AT_ORIGIN).map(({ shaft }) => shaft);
    bridges.useShafts(new BridgeShafts([axle, wide]));
    const ungripping = reported(bridges, east, AT_ORIGIN).map(({ shaft }) => shaft);
    bridges.useShafts(new BridgeShafts([wide]));

    expect({
      gripping,
      ungripping,
      none: {
        count: bridges.count(east, AT_ORIGIN),
        shafts: reported(bridges, east, AT_ORIGIN).map(({ shaft }) => shaft),
      },
    }).toEqual({ gripping: [2], ungripping: [0], none: { count: 0, shafts: [NO_SHAFT] } });
  });
});
