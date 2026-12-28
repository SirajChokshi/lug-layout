import {
  CAP_ROOT,
  GENDER_FEMALE,
  GENDER_MALE,
  SECTION_FLARE_JOINS_PREVIOUS,
  SECTION_ROUND,
  SnapShapes,
} from "@brr/domain";
import { describe, expect, it } from "vitest";
import { REASON, REMEDY } from "../outcomes/outcome-codes.ts";
import { hiddenLayerSubject } from "../outcomes/reason-subjects.ts";
import type { ConnectorKindView, HoverMateCount, PlacedModelView } from "./placement-hover.ts";
import { connectorKind, hiddenFootingReasons } from "./placement-hover-view.ts";

const named = (id: string) => ({ kind: "core:placement", id, name: id });

describe("hiddenFootingReasons", () => {
  const ada = hiddenLayerSubject(2, "Ada");
  const bea = hiddenLayerSubject(5, "Bea");
  const socket: ConnectorKindView = { gender: "female", slides: false, stud: false, sections: [] };
  const placed = (id: string, hiddenLayer?: typeof ada): PlacedModelView => ({
    id,
    item: `custom:${id}`,
    label: id,
    pose: { x: 0, z: 0, yPlates: 0, rot: 0 },
    ...(hiddenLayer && { hiddenLayer }),
  });
  const mate = (joints: number, partners: ReadonlyArray<PlacedModelView>): HoverMateCount => ({
    kind: socket,
    partnerKinds: [],
    connectors: joints,
    seatable: joints,
    joints,
    jointIds: new Set(),
    partners,
    inferred: 0,
  });
  const remedies = [{ code: REMEDY.showLayer, subjects: [] }];

  it("gives no warning for a model that stands on and joins only models a builder can see", () => {
    expect(
      hiddenFootingReasons({
        lifts: [],
        restsOn: [placed("plate")],
        mates: [mate(4, [placed("plate")])],
        bridges: [{ pin: "Technic Pin", holes: 2, partners: [placed("module")], waiting: false }],
      }),
    ).toEqual([]);
  });

  it("names each hidden model a placed model stands on once, by its layer, then the hidden models it only joins, and leaves out a replaced plate, a joint that didn't seat and a pin that doesn't fit", () => {
    expect(
      hiddenFootingReasons({
        lifts: [placed("replaced", ada)],
        restsOn: [
          placed("plate", ada),
          placed("kiosk", ada),
          placed("deck", bea),
          placed("seen"),
          placed("replaced", ada),
        ],
        mates: [
          mate(4, [placed("plate", ada), placed("wall", ada)]),
          mate(0, [placed("unseated", ada)]),
        ],
        bridges: [
          { pin: "Technic Pin", holes: 2, partners: [placed("module", bea)], waiting: false },
          { pin: null, holes: 2, partners: [placed("unpinned", bea)], waiting: false },
        ],
      }),
    ).toEqual([
      { code: REASON.standsOnHidden, subjects: [named("plate"), named("kiosk"), ada], remedies },
      { code: REASON.standsOnHidden, subjects: [named("deck"), bea], remedies },
      { code: REASON.joinsHidden, subjects: [named("wall"), ada], remedies },
      { code: REASON.joinsHidden, subjects: [named("module"), bea], remedies },
    ]);
  });
});

describe("connectorKind", () => {
  it("reports a friction pin's flare at its own size, the section that tells a pin from a plain round peg", () => {
    const shapes = new SnapShapes();
    const pin = shapes.intern(
      CAP_ROOT,
      false,
      [SECTION_ROUND, SECTION_ROUND, SECTION_FLARE_JOINS_PREVIOUS],
      [8, 6, 6.25],
      [2, 16, 2],
    );
    const hole = shapes.intern(
      0,
      true,
      [SECTION_ROUND, SECTION_ROUND, SECTION_ROUND],
      [8, 6, 8],
      [2, 16, 2],
    );
    expect([
      connectorKind(shapes, pin, GENDER_MALE, new Set()),
      connectorKind(shapes, hole, GENDER_FEMALE, new Set()),
    ]).toEqual([
      {
        gender: "male",
        slides: false,
        stud: false,
        sections: [
          { profile: "round", sizeLdu: 8, lengthLdu: 2 },
          { profile: "round", sizeLdu: 6, lengthLdu: 16 },
          { profile: "flare", sizeLdu: 6.25, lengthLdu: 2 },
        ],
      },
      {
        gender: "female",
        slides: true,
        stud: false,
        sections: [
          { profile: "round", sizeLdu: 8, lengthLdu: 2 },
          { profile: "round", sizeLdu: 6, lengthLdu: 16 },
          { profile: "round", sizeLdu: 8, lengthLdu: 2 },
        ],
      },
    ]);
  });
});
