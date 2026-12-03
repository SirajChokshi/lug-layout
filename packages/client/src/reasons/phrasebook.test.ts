import { reasonOf, type ReasonBlocker } from "@brr/domain";
import { expect, it } from "vitest";
import { HELD_MODEL_ID } from "../edit/track-obstacles.ts";
import { reasonLine, subjectLine, type AnyReason } from "./phrasebook.ts";
import { SceneWords } from "./scene-words.ts";

const BOX = { minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 8, maxZ: 640 };
const HELD_ITEM = "ldraw:3811@2";
const MODELS = new Map([
  [4, { item: HELD_ITEM, label: "3811 Baseplate 32 x 32, Green", box: BOX }],
  [7, { item: "import:cottage", label: "my_cottage.ldr", box: BOX }],
  [9, { item: "omr:10264-1", label: "10264-1 Corner Garage", box: BOX }],
]);
const PIECES = new Map([[2, { label: "Train Track 9V Curved", box: BOX }]]);
const LAYERS = new Map([[3, "Cottages"]]);

const words = new SceneWords({
  model: (id) => MODELS.get(id) ?? null,
  piece: (index) => PIECES.get(index) ?? null,
  layer: (id) => LAYERS.get(id) ?? null,
  heldItem: () => HELD_ITEM,
  heldLabel: () => "3811 Baseplate 32 x 32, Green",
});

const model = (id: number): ReasonBlocker => ({ kind: "model", id });
const piece: ReasonBlocker = { kind: "piece", index: 2 };
const train: ReasonBlocker = { kind: "train", label: "10205-1 Locomotive (2002)" };
const layer: ReasonBlocker = { kind: "layer", id: 3 };

it.each<[AnyReason, string]>([
  [
    reasonOf("core.overlap", { blockers: [model(4)] }),
    "Overlaps another 3811 Baseplate 32 × 32, Green",
  ],
  [reasonOf("core.overlap", { blockers: [model(7)] }), "Overlaps my cottage"],
  [
    reasonOf("core.overlap", {
      blockers: [model(9)],
      remedies: [{ kind: "turn", quarterTurns: 1 }],
    }),
    "Overlaps 10264-1 Corner Garage · R turns it to fit",
  ],
  [
    reasonOf("core.overlap", {
      blockers: [model(9)],
      remedies: [{ kind: "turn", quarterTurns: 3 }],
    }),
    "Overlaps 10264-1 Corner Garage · Shift+R turns it to fit",
  ],
  [reasonOf("core.overlap", { blockers: [model(99)] }), "Overlaps something"],
  [reasonOf("core.no-support"), "Nothing here to rest on"],
  [
    reasonOf("core.lift-strands", { blockers: [piece] }),
    "Can't replace the plates under it: Train Track 9V Curved would be left without support",
  ],
  [
    reasonOf("core.shapes-pending", { blockers: [train] }),
    "Waiting for part shapes to check it against 10205-1 Locomotive (2002)…",
  ],
  [
    reasonOf("core.shape-missing", { blockers: [model(9)] }, { part: "3001 Brick 2 x 4" }),
    "Can't check it against 10264-1 Corner Garage: the shape of 3001 Brick 2 x 4 didn't load",
  ],
  [
    reasonOf("layers.locked", { blockers: [layer] }),
    'Layer "Cottages" is locked, so nothing can be added to it',
  ],
  [
    reasonOf("layers.hidden", { blockers: [layer] }),
    'Layer "Cottages" is hidden, so nothing can be added to it',
  ],
  [
    reasonOf("track.crosses-piece", { blockers: [piece] }),
    "Crosses the Train Track 9V Curved laid there",
  ],
  [reasonOf("track.crosses-run"), "Crosses the run you're drawing"],
  [reasonOf("track.runs-into-model", { blockers: [model(7)] }), "Runs into my cottage"],
  [
    reasonOf("track.on-studless-top", { blockers: [model(9)] }),
    "Would sit on 10264-1 Corner Garage where it has no studs",
  ],
  [
    reasonOf("track.locked-layer", { blockers: [layer] }),
    'The track there is on locked layer "Cottages"',
  ],
  [
    reasonOf("track.train-on-piece", { blockers: [train] }),
    "10205-1 Locomotive (2002) stands on this track",
  ],
  [
    reasonOf("rolling.off-rails", { blockers: [piece], remedies: [{ kind: "onto-rails" }] }),
    "Not on the rails · Move it onto the track",
  ],
  [reasonOf("rolling.seat-by-click"), "Stands on the rails here: a click sets it on them"],
  [
    reasonOf("rolling.cuts-train", { blockers: [train] }),
    "Cuts through 10205-1 Locomotive (2002) standing there",
  ],
  [reasonOf("roads.overlap", {}, { cells: 1 }), "Overlaps 1 stud of road"],
  [reasonOf("roads.overlap", {}, { cells: 12 }), "Overlaps 12 studs of road"],
])("says %j as a builder reads it", (reason, line) => {
  expect(reasonLine(reason, words)).toBe(line);
});

it("names the held model itself as the held item, and a blocker that has gone as something", () => {
  expect({
    held: reasonLine(
      reasonOf("track.runs-into-model", { blockers: [model(HELD_MODEL_ID)] }),
      words,
    ),
    gone: reasonLine(
      reasonOf("track.crosses-piece", { blockers: [{ kind: "piece", index: 5 }] }),
      words,
    ),
  }).toEqual({
    held: "Runs into another 3811 Baseplate 32 × 32, Green",
    gone: "Crosses the track laid there",
  });
});

it("puts a member's name before its reason when a group or fill names which member was refused, and calls a copy of that member another", () => {
  expect({
    other: subjectLine("brick-2x4.ldr", reasonOf("core.overlap", { blockers: [model(9)] }), words),
    copy: subjectLine("my_cottage.ldr", reasonOf("core.overlap", { blockers: [model(7)] }), words),
  }).toEqual({
    other: "brick-2x4: overlaps 10264-1 Corner Garage",
    copy: "my cottage: overlaps another my cottage",
  });
});

it("finds the box of each blocker it can see, and none for a train, a layer or the held model", () => {
  expect(
    words.boxesOf(
      reasonOf("core.overlap", {
        blockers: [model(9), piece, train, layer, model(HELD_MODEL_ID), model(99)],
      }),
    ),
  ).toEqual([BOX, BOX]);
});
