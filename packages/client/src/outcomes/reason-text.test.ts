import { CORE_REASON, CORE_REMEDY, type Reason, type Subject } from "@brr/schema/outcome";
import { expect, it } from "vitest";
import { ROAD_REASON } from "../edit/road-reasons.ts";
import { TRACK_REASON } from "../edit/track-reasons.ts";
import { RAIL_REASON, RAIL_REMEDY } from "../trains/rail-reasons.ts";
import { REASON, SUBJECT } from "./outcome-codes.ts";
import {
  colourSubject,
  heldSubject,
  layerSubject,
  oldPartSubject,
  partSubject,
  trackPieceSubject,
  trainSubject,
} from "./reason-subjects.ts";
import { reasonLine, reasonText, subjectLine } from "./reason-text.ts";

const placement = (id: string, name: string): Subject => ({ kind: "core:placement", id, name });
const plate = placement("0:3:1", "3811 Baseplate 32 x 32, Green");
const cottage = placement("0:4:1", "my_cottage.ldr");
const garage = placement("1:0:2", "10264-1 Corner Garage");
const curve = trackPieceSubject(2, "Train Track 9V Curved");
const train = trainSubject("10205-1 Locomotive (2002)");
const cottages = layerSubject(3, "Cottages");
const held = { held: "3811 Baseplate 32 × 32, Green" };

function reason(code: Reason["code"], subjects: ReadonlyArray<Subject> = [], extra = {}): Reason {
  return { code, subjects: [...subjects], ...extra };
}

it.each<[Reason, string]>([
  [reason(CORE_REASON.collides, [plate]), "Overlaps another 3811 Baseplate 32 × 32, Green"],
  [reason(CORE_REASON.collides, [cottage]), "Overlaps my cottage"],
  [
    reason(CORE_REASON.collides, [garage], {
      remedies: [{ code: CORE_REMEDY.turn, subjects: [], turn: 4 }],
    }),
    "Overlaps 10264-1 Corner Garage · press R to turn it",
  ],
  [
    reason(CORE_REASON.collides, [garage], {
      remedies: [{ code: CORE_REMEDY.turn, subjects: [], turn: 12 }],
    }),
    "Overlaps 10264-1 Corner Garage · press Shift+R to turn it back",
  ],
  [reason(CORE_REASON.collides, [{ kind: "core:placement", id: "9" }]), "Overlaps something"],
  [reason(CORE_REASON.noSupport), "Nothing here to rest on"],
  [
    reason(REASON.replaceStrands, [curve]),
    "Can't replace the plates under it: Train Track 9V Curved would be left without support",
  ],
  [
    reason(CORE_REASON.shapesPending, [train]),
    "Waiting for part shapes to check it against 10205-1 Locomotive (2002)…",
  ],
  [
    reason(CORE_REASON.shapeMissing, [garage, partSubject("ldraw:3001", "Brick 2 x 4")]),
    "Can't check it against 10264-1 Corner Garage: the shape of Brick 2 × 4 didn't load",
  ],
  [
    reason(REASON.layerLocked, [cottages]),
    'Layer "Cottages" is locked, so nothing can be added to it',
  ],
  [
    reason(REASON.layerHidden, [cottages]),
    'Layer "Cottages" is hidden, so nothing can be added to it',
  ],
  [reason(TRACK_REASON.crossesPiece, [curve]), "Crosses the Train Track 9V Curved laid there"],
  [reason(TRACK_REASON.crossesPiece, [trackPieceSubject(5, null)]), "Crosses the track laid there"],
  [reason(TRACK_REASON.crossesRun), "Crosses the run you're drawing"],
  [reason(TRACK_REASON.runsInto, [cottage]), "Runs into my cottage"],
  [
    reason(TRACK_REASON.runsInto, [heldSubject("3811 Baseplate 32 x 32, Green")]),
    "Runs into another 3811 Baseplate 32 × 32, Green",
  ],
  [
    reason(TRACK_REASON.onStudlessTop, [garage]),
    "Would sit on 10264-1 Corner Garage where it has no studs",
  ],
  [reason(TRACK_REASON.trainOnPiece, [train]), "10205-1 Locomotive (2002) stands on this track"],
  [
    reason(RAIL_REASON.offRails, [curve], {
      remedies: [{ code: RAIL_REMEDY.ontoRails, subjects: [] }],
    }),
    "Not on the rails · move it onto the track",
  ],
  [reason(RAIL_REASON.seatByClick), "Stands on the rails here: a click sets it on them"],
  [reason(REASON.trackLocked, [cottages]), 'The track there is on locked layer "Cottages"'],
  [
    reason(RAIL_REASON.cutsTrain, [train], {
      remedies: [{ code: CORE_REMEDY.clear, subjects: [train] }],
    }),
    "Cuts through 10205-1 Locomotive (2002) standing there · move or delete 10205-1 Locomotive (2002) first",
  ],
  [reason(ROAD_REASON.overlap, [], { count: 1 }), "Overlaps 1 stud of road"],
  [reason(ROAD_REASON.overlap, [], { count: 12 }), "Overlaps 12 studs of road"],
])("says %j as a builder reads it", (said, line) => {
  expect(reasonLine(said, held)).toBe(line);
});

it("words the moved and unloaded parts of a world it opened from their subjects, tallying repeated parts in a colour, and the track pieces and trains it kept by part", () => {
  const baseplate = partSubject("ldraw:3811", "3811");
  const yellow = colourSubject(14, "Yellow");
  expect({
    moved: reasonText(
      reason(
        REASON.partsMoved,
        [
          oldPartSubject("ldraw:262", "262"),
          baseplate,
          oldPartSubject("ldraw:2865", "2865"),
          partSubject("ldraw:74746", "74746"),
        ],
        { count: 2 },
      ),
    ),
    unloaded: reasonText(
      reason(
        REASON.partsUnloaded,
        [
          baseplate,
          yellow,
          partSubject("ldraw:3811m", "3811m"),
          colourSubject(2, "Green"),
          baseplate,
          yellow,
        ],
        { count: 3 },
      ),
    ),
    one: reasonText(
      reason(REASON.partsUnloaded, [baseplate, colourSubject(4, "Red")], { count: 1 }),
    ),
    kinds: reasonText(
      reason(
        REASON.partsUnloaded,
        [
          baseplate,
          yellow,
          { kind: SUBJECT.trackPiece, id: "track 0", name: "2865" },
          { kind: SUBJECT.trackPiece, id: "track 1", name: "2865" },
          { kind: SUBJECT.train, id: "train 0", name: "10133-1 in colour 9999" },
        ],
        { count: 4 },
      ),
    ),
  }).toEqual({
    moved: "Updated from older part numbers (262 is now 3811, 2865 is now 74746).",
    unloaded:
      "3 placements couldn't be loaded: 3811 in Yellow ×2, 3811m in Green. They're kept in the world file but not drawn or counted.",
    one: "1 placement couldn't be loaded: 3811 in Red. It's kept in the world file but not drawn or counted.",
    kinds:
      "1 placement couldn't be loaded: 3811 in Yellow. It's kept in the world file but not drawn or counted. 2 track pieces couldn't be loaded: 2865 ×2. They're kept in the world file but not drawn or counted. 1 train couldn't be loaded: 10133-1 in colour 9999. It's kept in the world file but not drawn or counted.",
  });
});

it("keeps R6's own phrases, and reads an unknown code by its detail and leaves an unknown remedy out", () => {
  expect([
    reasonText(reason(REASON.noTrain)),
    reasonText(
      reason("brick-pins:unknown", [], {
        detail: "the pin is bent",
        remedies: [{ code: "brick-pins:straighten", subjects: [] }],
      }),
    ),
  ]).toEqual([
    "no train is on the rails: hold a train over the track and click to set it down",
    "the pin is bent",
  ]);
});

it("puts a member's name before its reason when a group or fill names which member was refused, and calls a copy of that member another", () => {
  expect({
    other: subjectLine("brick-2x4.ldr", reason(CORE_REASON.collides, [garage])),
    copy: subjectLine("my_cottage.ldr", reason(CORE_REASON.collides, [cottage])),
  }).toEqual({
    other: "brick-2x4: overlaps 10264-1 Corner Garage",
    copy: "my cottage: overlaps another my cottage",
  });
});
