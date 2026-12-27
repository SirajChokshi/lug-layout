import { CORE_REASON, CORE_REMEDY, type Reason, type Subject } from "@brr/schema/outcome";
import { expect, it } from "vitest";
import { ROAD_REASON } from "../edit/road-reasons.ts";
import { TRACK_REASON, TRACK_REMEDY } from "../edit/track-reasons.ts";
import { RAIL_REASON, RAIL_REMEDY } from "../trains/rail-reasons.ts";
import { STUDIO_REASON, STUDIO_REMEDY } from "../import/studio-reasons.ts";
import { WORLD_FILE_REASON } from "@brr/schema/world";
import { REASON, REMEDY, SUBJECT } from "./outcome-codes.ts";
import { PLAN_TRACK_REASON, PLAN_TRACK_REMEDY } from "@brr/domain";
import {
  colourSubject,
  heldSubject,
  hiddenLayerSubject,
  layerSubject,
  oldPartSubject,
  partSubject,
  trackPieceSubject,
  trainSubject,
  layoutPieceSubject,
  ledBy,
  memberSubject,
  planSubject,
} from "./reason-subjects.ts";
import { reasonLine, reasonText } from "./reason-text.ts";

const placement = (id: string, name: string): Subject => ({ kind: "core:placement", id, name });
const plate = placement("0:3:1", "3811 Baseplate 32 x 32, Green");
const cottage = placement("0:4:1", "my_cottage.ldr");
const garage = placement("1:0:2", "10264-1 Corner Garage");
const curve = trackPieceSubject(2, "Train Track 9V Curved");
const train = trainSubject("10205-1 Locomotive (2002)");
const cottages = layerSubject(3, "Cottages");
const ada = hiddenLayerSubject(2, "Ada");
const showLayer = { remedies: [{ code: REMEDY.showLayer, subjects: [] }] };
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
    reason(CORE_REASON.noSupport, [], { detail: "2 of 112 have nothing to rest on" }),
    "2 of 112 have nothing to rest on",
  ],
  [
    reason(CORE_REASON.collides, [garage], {
      remedies: [{ code: CORE_REMEDY.clear, subjects: [] }],
    }),
    "Overlaps 10264-1 Corner Garage · move or delete it first",
  ],
  [
    reason(REASON.replaceStrands, [curve]),
    "Can't replace the plates under it: it holds up the Train Track 9V Curved laid there. To place this, move that track off it first",
  ],
  [
    reason(REASON.replaceStrands, [curve, garage]),
    "Can't replace 10264-1 Corner Garage under it: it holds up the Train Track 9V Curved laid there. To place this, move that track off it first",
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
    reason(REASON.stayedLocked, [cottage, cottages]),
    'My cottage stayed where it was, because layer "Cottages" is locked',
  ],
  [
    reason(REASON.stayedLocked, [cottage, garage, trackPieceSubject(5, null)]),
    "2 models and 1 track piece stayed where they were, because of locked layers",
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
  [
    reason(TRACK_REASON.trainOnPiece, [train], {
      remedies: [{ code: TRACK_REMEDY.moveTrainOff, subjects: [] }],
    }),
    "10205-1 Locomotive (2002) stands on this track · move it off to unlock this track",
  ],
  [
    reason(RAIL_REASON.offRails, [curve], {
      remedies: [{ code: RAIL_REMEDY.ontoRails, subjects: [] }],
    }),
    "Not on the rails · move it onto the track",
  ],
  [reason(RAIL_REASON.seatByClick), "Stands on the rails here: a click sets it on them"],
  [
    reason(REASON.trackLocked, [cottages], {
      remedies: [{ code: REMEDY.unlockLayer, subjects: [] }],
    }),
    'The track there is on locked layer "Cottages" · click its lock in Layers to unlock it',
  ],
  [
    reason(RAIL_REASON.cutsTrain, [train], {
      remedies: [{ code: CORE_REMEDY.clear, subjects: [train] }],
    }),
    "Cuts through 10205-1 Locomotive (2002) standing there · move or delete 10205-1 Locomotive (2002) first",
  ],
  [reason(ROAD_REASON.overlap, [], { count: 1 }), "Overlaps 1 stud of road"],
  [reason(ROAD_REASON.overlap, [], { count: 12 }), "Overlaps 12 studs of road"],
  [
    reason(CORE_REASON.collides, [plate, ada]),
    'Overlaps another 3811 Baseplate 32 × 32, Green on hidden layer "Ada"',
  ],
  [
    reason(CORE_REASON.collides, [{ ...plate, at: { x: 10240, y: 0, z: 0 } }, ada], showLayer),
    'Overlaps 3811 Baseplate 32 × 32, Green at stud 32, 0 on hidden layer "Ada" · click its eye in Layers to show it',
  ],
  [
    reason(CORE_REASON.collides, [garage, partSubject("1", "Brick 2 x 4"), ada]),
    'Overlaps the Brick 2 × 4 of 10264-1 Corner Garage on hidden layer "Ada"',
  ],
  [
    reason(CORE_REASON.collides, [garage, { kind: SUBJECT.held, id: "4", name: "Awning" }, ada]),
    'Its Awning overlaps 10264-1 Corner Garage on hidden layer "Ada"',
  ],
  [
    reason(REASON.standsOnHidden, [cottage, ada], showLayer),
    'It stands on my cottage on hidden layer "Ada" · click its eye in Layers to show it',
  ],
  [
    reason(REASON.standsOnHidden, [plate, ada]),
    'It stands on another 3811 Baseplate 32 × 32, Green on hidden layer "Ada"',
  ],
  [
    reason(REASON.joinsHidden, [cottage, garage, ada], showLayer),
    'It joins my cottage and 10264-1 Corner Garage on hidden layer "Ada" · click its eye in Layers to show it',
  ],
  [
    reason(REASON.tipsOff, [cottage, ada]),
    'Would tip off my cottage on hidden layer "Ada", its weight isn\'t over what it stands on',
  ],
  [
    reason(TRACK_REASON.crossesPiece, [curve, ada]),
    'Crosses the Train Track 9V Curved laid there on hidden layer "Ada"',
  ],
  [reason(TRACK_REASON.runsInto, [cottage, ada]), 'Runs into my cottage on hidden layer "Ada"'],
  [
    reason(TRACK_REASON.onStudlessTop, [garage, ada]),
    'Would sit on 10264-1 Corner Garage on hidden layer "Ada" where it has no studs',
  ],
  [
    reason(CORE_REASON.shapesPending, [garage, ada]),
    'Waiting for part shapes to check it against 10264-1 Corner Garage on hidden layer "Ada"…',
  ],
  [
    reason(CORE_REASON.shapeMissing, [garage, partSubject("ldraw:3001", "Brick 2 x 4"), ada]),
    "Can't check it against 10264-1 Corner Garage on hidden layer \"Ada\": the shape of Brick 2 × 4 didn't load",
  ],
])("says %j as a builder reads it", (said, line) => {
  expect(reasonLine(said, held)).toBe(line);
});

const section = (name: string): Subject => ({ kind: "core:section", id: name, name });
const copyAgain = [{ code: CORE_REMEDY.copyAgain, subjects: [] }];

it.each<[Reason, string]>([
  [reason(CORE_REASON.emptyFile), "the file is empty"],
  [reason(CORE_REASON.notLdraw, [], { count: 1 }), "one of its lines isn't LDraw"],
  [reason(CORE_REASON.notLdraw, [], { count: 2 }), "2 of its lines aren't LDraw"],
  [
    reason(CORE_REASON.damagedLines, [], { count: 1 }),
    "one of its part lines is damaged, so it draws nothing",
  ],
  [
    reason(CORE_REASON.damagedLines, [], { count: 2 }),
    "2 of its part lines are damaged, so it draws nothing",
  ],
  [reason(CORE_REASON.noParts), "it has only comments, no parts"],
  [
    reason(CORE_REASON.submodelLoop, [section("a.ldr"), section("b.ldr")]),
    "its submodels refer to each other in a loop: a.ldr → b.ldr → a.ldr",
  ],
  [reason(CORE_REASON.submodelLoop, [section("a.ldr")]), "its submodel a.ldr includes itself"],
  [
    reason(CORE_REASON.submodelTooDeep, [section("deep.ldr")], { count: 32 }),
    "its submodels nest more than 32 deep at deep.ldr",
  ],
  [
    reason(CORE_REASON.offGrid, [], { detail: "at phase [0, 0] the model reaches into 757 studs" }),
    "its parts sit between studs, so it can't stand on the table's stud grid",
  ],
  [
    reason(CORE_REASON.offGrid, [], { count: 2 }),
    "its parts sit between studs, so it can't stand on the table's stud grid; 2 parts' connector records couldn't be read",
  ],
  [
    reason(STUDIO_REASON.empty, [], { remedies: copyAgain }),
    "the file is empty · download or copy it again",
  ],
  [
    reason(STUDIO_REASON.incomplete, [], { remedies: copyAgain }),
    "the file is incomplete or damaged · download or copy it again",
  ],
  [
    reason(STUDIO_REASON.encrypted, [], {
      remedies: [{ code: STUDIO_REMEDY.resave, subjects: [] }],
    }),
    "it's an encrypted file from an older Studio · open it in a current Studio, save it again, and import the new file",
  ],
  [reason(STUDIO_REASON.tooLarge), "the Studio file is too big to read once it's unpacked"],
  [
    reason(STUDIO_REASON.damaged, [], { remedies: copyAgain }),
    "the Studio file is damaged · download or copy it again",
  ],
  [
    reason(STUDIO_REASON.noModel, [], {
      remedies: [{ code: STUDIO_REMEDY.resave, subjects: [] }],
    }),
    "the Studio file has no model in it · open it in a current Studio, save it again, and import the new file",
  ],
  [
    reason(REASON.partUnofficial, [partSubject("u9001.dat", "u9001.dat")]),
    "u9001.dat is an unofficial LDraw part that isn't on the allowlist",
  ],
  [
    reason(REASON.partUnofficial, [
      partSubject("u9001.dat", "u9001.dat"),
      partSubject("u9002.dat", "u9002.dat"),
    ]),
    "u9001.dat and u9002.dat are unofficial LDraw parts that aren't on the allowlist",
  ],
  [reason(CORE_REASON.nothingDrawn), "nothing in it could be drawn"],
  [
    reason(REASON.studioLayout, [], { remedies: [{ code: REMEDY.exportAsLdraw, subjects: [] }] }),
    "a Studio file imports as one model · export it from Studio as LDraw (.mpd) to import its submodels as a layout",
  ],
  [
    reason(REASON.libraryUnanswered, [partSubject("3001.dat", "3001.dat")], {
      remedies: [{ code: REMEDY.tryAgain, subjects: [] }],
    }),
    "the part library didn't answer for 3001.dat · try again",
  ],
  [
    reason(WORLD_FILE_REASON.incomplete, [], { remedies: copyAgain }),
    "the file is incomplete: it was cut short · download or copy it again",
  ],
  [reason(WORLD_FILE_REASON.notSaved), "it isn't a file Brick Railroad saved"],
  [
    reason(WORLD_FILE_REASON.newer),
    "it was saved by a newer version of Brick Railroad; reload the page to get that version",
  ],
  [
    reason(WORLD_FILE_REASON.damaged, [], {
      detail: "shards/-1_-1.json: fails its CRC-32 or size check",
      remedies: copyAgain,
    }),
    "the file is damaged · download or copy it again",
  ],
  [
    reason(REASON.unsavedEdits, [{ kind: "lug:world", id: "w1", name: "World 1" }], {
      detail: "QuotaExceededError",
      remedies: [
        { code: REMEDY.retrySave, subjects: [] },
        { code: REMEDY.exportWorld, subjects: [] },
      ],
    }),
    '"World 1" has edits that weren\'t saved (QuotaExceededError) · retry the save or export the world',
  ],
  [
    reason(REASON.unsavedEdits, [{ kind: "lug:world", id: "w1", name: "World 1" }], {
      remedies: [
        { code: REMEDY.retrySave, subjects: [] },
        { code: REMEDY.exportWorld, subjects: [] },
        { code: REMEDY.discardUnsaved, subjects: [] },
      ],
    }),
    '"World 1" has edits that weren\'t saved · retry the save, export the world or discard the unsaved edits to go back to its last save',
  ],
  [
    reason(REASON.libraryUnserved, [partSubject("3001.dat", "3001.dat")], {
      remedies: [{ code: REMEDY.tryAgain, subjects: [] }],
    }),
    "the part library didn't serve 3001.dat · try again",
  ],
  [
    reason(REASON.libraryBusy, [partSubject("3001.dat", "3001.dat")], {
      remedies: [{ code: REMEDY.tryInAMinute, subjects: [] }],
    }),
    "the part library is busy and didn't send 3001.dat · try again in a minute",
  ],
  [
    reason(REASON.planClosed, [planSubject("plan-2", "Station")], {
      remedies: [
        { code: REMEDY.reopenPlan, subjects: [] },
        { code: REMEDY.exportAnotherPlan, subjects: [] },
      ],
    }),
    '"Station" is no longer open · open it again or export another plan',
  ],
])("says what was wrong with a file, and what to do, for %j", (said, line) => {
  expect(reasonText(said)).toBe(line);
});

const file = (name: string): Subject => ({ kind: SUBJECT.file, id: name, name });

it.each<[Reason, string]>([
  [reason(CORE_REASON.emptyFile, [file("empty.ldr")]), "empty.ldr: the file is empty"],
  [
    reason(CORE_REASON.submodelLoop, [file("loop.mpd"), section("a.ldr"), section("b.ldr")]),
    "loop.mpd: its submodels refer to each other in a loop: a.ldr → b.ldr → a.ldr",
  ],
  [
    reason(REASON.libraryUnanswered, [file("my-tree.ldr"), partSubject("3001.dat", "3001.dat")], {
      remedies: [{ code: REMEDY.tryAgain, subjects: [] }],
    }),
    "my-tree.ldr: the part library didn't answer for 3001.dat · try again",
  ],
  [
    reason(STUDIO_REASON.encrypted, [file("old.io")], {
      remedies: [{ code: STUDIO_REMEDY.resave, subjects: [] }],
    }),
    "old.io: it's an encrypted file from an older Studio · open it in a current Studio, save it again, and import the new file",
  ],
  [
    reason(REASON.notAModelFile, [file("shopping-list.txt")]),
    "shopping-list.txt isn't a model file: import LDraw (.ldr, .mpd, .dat) or Studio (.io) files",
  ],
])(
  "names the file a reason is about once, when one outcome reports several files, for %j",
  (said, line) => {
    expect(reasonText(said)).toBe(line);
  },
);

function leftOffTables(names: ReadonlyArray<string>): Reason {
  return {
    code: REASON.leftOffTables,
    subjects: names.map((name, at) => ({ kind: SUBJECT.placement, id: `${at}`, name })),
  };
}

it("says how many models no longer stand on a table before it names them, each name once with its count, and counts the models it leaves unnamed", () => {
  const plates = Array.from({ length: 16 }, () => "Baseplate 32 x 32, Green");

  expect(reasonText(leftOffTables(plates))).toBe(
    "16 models no longer stand on a table: Baseplate 32 x 32, Green ×16",
  );
  expect(reasonText(leftOffTables(["my-shed.ldr"]))).toBe(
    "my-shed.ldr no longer stands on a table",
  );
  expect(
    reasonText(leftOffTables([...plates, "my-shed.ldr", "my-crane.ldr", "my-crane.ldr", "a", "a"])),
  ).toBe(
    "21 models no longer stand on a table: Baseplate 32 x 32, Green ×16, my-shed.ldr, my-crane.ldr ×2 and 2 more",
  );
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

it("words the plan's track rows: a reversing loop on a table or through its first piece, and unverified track laid or held in a user's model", () => {
  const isolate = [{ code: PLAN_TRACK_REMEDY.markIsolated, subjects: [] }];
  const fxCurve = placement("0:43", "Fx Bricks Curve R56 #43");
  const fx = { kind: "core:part" as const, id: "fx:FxTrackR56", name: "Fx Bricks Curve R56" };
  expect([
    reasonLine(
      reason(
        PLAN_TRACK_REASON.reversingLoop,
        [{ kind: SUBJECT.table, id: "t2", name: "Table 2" }],
        {
          count: 21,
          remedies: isolate,
        },
      ),
    ),
    reasonLine(
      reason(
        PLAN_TRACK_REASON.reversingLoop,
        [placement("0:19", "Train Track 9V Switch Right #19")],
        {
          count: 21,
          remedies: isolate,
        },
      ),
    ),
    reasonLine(reason(PLAN_TRACK_REASON.posesUnverified, [fxCurve], { count: 1 })),
    reasonLine(
      reason(
        PLAN_TRACK_REASON.posesUnverified,
        [placement("1:0", "My wide run at stud 0, 64"), fx],
        {
          count: 2,
        },
      ),
    ),
  ]).toEqual([
    "Reversing loop on Table 2 (21 pieces): it turns a train round, which shorts two-rail powered track · mark it isolated if it has an insulated section or auto-reverser",
    "Reversing loop through Train Track 9V Switch Right #19 (21 pieces): it turns a train round, which shorts two-rail powered track · mark it isolated if it has an insulated section or auto-reverser",
    "Fx Bricks Curve R56 #43: its connector poses haven't been verified, so its joins can't be checked",
    "My wide run at stud 0, 64 holds 2 × Fx Bricks Curve R56, whose connector poses haven't been verified, so their joins can't be checked",
  ]);
});

it("opens a line with a model's or a file's own name as it is spelled, and starts any other line with a capital", () => {
  const oval = placement("1:0", "my-oval.mpd at stud 0, 0");
  const fx = { kind: "core:part" as const, id: "fx:FxTrackR56", name: "Fx Bricks Curve R56" };
  expect([
    reasonLine(reason(PLAN_TRACK_REASON.posesUnverified, [oval, fx], { count: 4 })),
    reasonLine(reason(PLAN_TRACK_REASON.posesUnverified, [oval], { count: 1 })),
    reasonLine(reason(REASON.alreadyImported, [file("my-oval.mpd")])),
    reasonLine(reason(REASON.noTrain)),
  ]).toEqual([
    "my-oval.mpd at stud 0, 0 holds 4 × Fx Bricks Curve R56, whose connector poses haven't been verified, so their joins can't be checked",
    "my-oval.mpd at stud 0, 0: its connector poses haven't been verified, so its joins can't be checked",
    "my-oval.mpd is already in Your models, so it isn't added again",
    "No train is on the rails: hold a train over the track and click to set it down",
  ]);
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

it("leads with the member or layout piece a reason names as its own subject, calls a copy of the member another, and phrases the rest of the reason without it", () => {
  const brick = memberSubject("brick-2x4.ldr");
  const myCottage = memberSubject("my_cottage.ldr");
  const grid = layoutPieceSubject("Grid.ldr");
  expect({
    other: reasonLine(ledBy(reason(CORE_REASON.collides, [garage]), brick)),
    copy: reasonLine(ledBy(reason(CORE_REASON.collides, [cottage]), myCottage)),
    hidden: reasonLine(ledBy(reason(CORE_REASON.collides, [garage, ada]), brick)),
    piece: reasonText(ledBy(reason(CORE_REASON.noParts), grid)),
    heightApart: reasonText(
      ledBy(
        reason(REASON.explained, [], {
          detail: "sits 12 LDU (1.5 plates) above brick-layout.ldr, between whole plates",
        }),
        layoutPieceSubject("tower.ldr"),
      ),
    ),
    loop: reasonText(
      ledBy(reason(CORE_REASON.submodelLoop, [section("a.ldr"), section("b.ldr")]), grid),
    ),
  }).toEqual({
    other: "brick-2x4: overlaps 10264-1 Corner Garage",
    copy: "my cottage: overlaps another my cottage",
    hidden: 'brick-2x4: overlaps 10264-1 Corner Garage on hidden layer "Ada"',
    piece: "Grid.ldr: it has only comments, no parts",
    heightApart: "tower.ldr: sits 12 LDU (1.5 plates) above brick-layout.ldr, between whole plates",
    loop: "Grid.ldr: its submodels refer to each other in a loop: a.ldr → b.ldr → a.ldr",
  });
});
