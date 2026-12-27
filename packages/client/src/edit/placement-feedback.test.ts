import type { Reason } from "@brr/schema/outcome";
import { expect, it } from "vitest";
import type { FillView } from "./fill-tool.ts";
import {
  ghostVerdict,
  lineText,
  placementFeedback,
  type PlacementView,
} from "./placement-feedback.ts";
import { distinctJoints } from "./placement-hover.ts";
import { hitReason } from "./placement-hover-view.ts";
import { hiddenLayerSubject } from "../outcomes/reason-subjects.ts";
import { reasonLine } from "../outcomes/reason-text.ts";
import type {
  ConnectorKindView,
  HoverMateCount,
  HoverRefusalHit,
  PlacedModelView,
  PlacementHover,
  SeamShortfall,
} from "./placement-hover.ts";

const TECHNIC_HOLE: ConnectorKindView = {
  gender: "female",
  slides: true,
  stud: false,
  sections: [
    { profile: "round", sizeLdu: 8, lengthLdu: 2 },
    { profile: "round", sizeLdu: 6, lengthLdu: 16 },
    { profile: "round", sizeLdu: 8, lengthLdu: 2 },
  ],
};
const FRICTION_PIN: ConnectorKindView = {
  gender: "male",
  slides: false,
  stud: false,
  sections: [
    { profile: "round", sizeLdu: 8, lengthLdu: 2 },
    { profile: "round", sizeLdu: 6, lengthLdu: 12 },
    { profile: "flare", sizeLdu: 6.25, lengthLdu: 6 },
  ],
};
const AXLE_END: ConnectorKindView = {
  gender: "male",
  slides: true,
  stud: false,
  sections: [{ profile: "axle", sizeLdu: 6, lengthLdu: 20 }],
};
const BAR_TUBE: ConnectorKindView = {
  gender: "female",
  slides: true,
  stud: false,
  sections: [{ profile: "round", sizeLdu: 4, lengthLdu: 16 }],
};
const SHORT_TUBE: ConnectorKindView = {
  gender: "female",
  slides: true,
  stud: false,
  sections: [{ profile: "round", sizeLdu: 4, lengthLdu: 8 }],
};
const STUD: ConnectorKindView = {
  gender: "male",
  slides: false,
  stud: true,
  sections: [{ profile: "round", sizeLdu: 6, lengthLdu: 4 }],
};
const BRICK_SOCKET: ConnectorKindView = {
  gender: "female",
  slides: false,
  stud: false,
  sections: [{ profile: "round", sizeLdu: 6, lengthLdu: 20 }],
};
const PLATE_SOCKET: ConnectorKindView = {
  gender: "female",
  slides: false,
  stud: false,
  sections: [{ profile: "round", sizeLdu: 6, lengthLdu: 4 }],
};

const HIP_SOCKET: ConnectorKindView = {
  gender: "female",
  slides: false,
  stud: false,
  sections: [{ profile: "round", sizeLdu: 6, lengthLdu: 11 }],
};
const HIP_PEG: ConnectorKindView = { ...HIP_SOCKET, gender: "male" };

function model(label: string, x: number): PlacedModelView {
  return { id: `0:${x}:0`, item: `custom:${label}`, label, pose: { x, z: 0, yPlates: 0, rot: 0 } };
}

const PINNED = model("custom-modular-pinned", 0);
const HOLED = model("custom-modular-holes", 320);
const BASEPLATE = model("Baseplate 32 x 32", 0);
const WAITING = { settled: false, turnSettled: false, accepted: false, hit: null };
const SHAPES_WAIT = "Waiting for part shapes to check Baseplate 32 x 32 against Market Street…";
const QUEUED = { queuedPlacement: { x: -320, z: 320 } };
const LOADING_BASEPLATE = {
  pendingItem: "ldraw:3811@2",
  catalog: [{ id: "ldraw:3811@2", label: "Baseplate_32_x_32, Green" }],
};

function mate(
  kind: ConnectorKindView,
  partnerKinds: ReadonlyArray<ConnectorKindView>,
  joints: number,
  partners: ReadonlyArray<PlacedModelView>,
  status: {
    readonly inferred?: number;
    readonly jointIds?: ReadonlyArray<number>;
    readonly connectors?: number;
    readonly seatable?: number;
  } = {},
): HoverMateCount {
  const connectors = status.connectors ?? joints * 2;
  return {
    kind,
    partnerKinds,
    connectors,
    seatable: status.seatable ?? connectors,
    joints,
    jointIds: new Set(status.jointIds ?? Array.from({ length: joints }, (_, joint) => joint)),
    partners,
    inferred: status.inferred ?? 0,
  };
}

function hover(
  placement: Partial<PlacementHover>,
  view: Partial<PlacementView> = {},
): PlacementView {
  const refused = placement.accepted === false;
  return {
    mode: "place",
    ghostSettled: false,
    gesture: null,
    fillDraft: null,
    pendingItem: null,
    queuedPlacement: null,
    catalog: [],
    placementMode: "assist",
    placementModeOverride: false,
    hover: {
      refusal: refused ? reasonLine(hitReason(placement.hit ?? null)) : null,
      placement: {
        pose: { x: 320, z: 0, yPlates: 0, rot: 0 },
        accepted: true,
        hit: null,
        mates: [],
        joints: distinctJoints(placement.mates ?? []),
        bridges: [],
        lifted: false,
        restsOn: [],
        lifts: [],
        turnBlocksSnap: false,
        turnMates: [],
        turnJoints: distinctJoints(placement.turnMates ?? []),
        turnRot: 0,
        mode: "assist",
        magnetised: false,
        magnet: { dxLdu: 0, dzLdu: 0, dyPlates: 0, distanceLdu: 0 },
        assistNeighbourhood: { ldu: 40, cells: 2, plates: 2 },
        settled: true,
        turnSettled: true,
        trackEnds: 0,
        trackJoins: 0,
        ...placement,
      },
    },
    ...view,
  };
}

const FILL: FillView = { wanted: 4, refused: 0, alreadyThere: 0, replaces: 0, overLimit: false };

const HIT: HoverRefusalHit = {
  placed: model("Market Street", 0),
  part: "ldraw:3700",
  partLabel: "Technic Brick 1 x 2 with Hole",
  wholeModel: false,
  inTheWay: null,
  hasCopies: false,
  cellX: 16,
  cellZ: -7,
  placedBottomLdu: 0,
  placedTopLdu: 24,
  heldBottomLdu: 8,
  heldTopLdu: 32,
};

it("says which hidden layer a model is on wherever the card names it: in the way, holding the held model up, joined by pins, along a seam or left behind by a move", () => {
  const ada = hiddenLayerSubject(2, "Ada");
  const bea = hiddenLayerSubject(5, "Bea");
  const onAda = (shown: PlacedModelView): PlacedModelView => ({ ...shown, hiddenLayer: ada });
  const street = onAda(HIT.placed);
  const lines = (placement: Partial<PlacementHover>): ReadonlyArray<string> =>
    (placementFeedback(hover(placement))?.lines ?? []).map(lineText);
  const landed = { pose: { x: 0, z: 0, yPlates: 3, rot: 0 }, lifted: true };
  const seam: SeamShortfall = {
    partner: onAda(PINNED),
    pinsMet: 1,
    pinPlaces: 2,
    endsJoined: 1,
    endsMissed: 1,
    missSource: "pinned",
    missAlongLdu: 40,
    missAsideLdu: 0,
    missPlates: 0,
  };
  const leaves = [{ placed: onAda(HOLED), joints: 2 }];
  const move = { kind: "move" as const, refusal: null, leaves };
  const moved = hover({}, { mode: "select", hover: null });
  expect({
    refused: lines({ accepted: false, hit: { ...HIT, placed: street } }),
    piece: reasonLine(
      hitReason({
        ...HIT,
        placed: street,
        hasCopies: true,
        inTheWay: { of: "placed", label: "Tow Truck", instance: 4 },
      }),
    ),
    landsOn: lines({
      ...landed,
      restsOn: [onAda(BASEPLATE)],
      mates: [mate(BRICK_SOCKET, [STUD], 4, [onAda(BASEPLATE)])],
    }),
    loose: lines({ ...landed, restsOn: [onAda(BASEPLATE)] }),
    bothHidden: lines({ mates: [mate(BRICK_SOCKET, [STUD], 4, [onAda(PINNED), onAda(HOLED)])] }),
    oneHidden: lines({ mates: [mate(BRICK_SOCKET, [STUD], 4, [PINNED, onAda(HOLED)])] }),
    twoLayers: lines({
      mates: [mate(BRICK_SOCKET, [STUD], 4, [onAda(PINNED), { ...HOLED, hiddenLayer: bea }])],
    }),
    pins: lines({
      bridges: [{ pin: "Technic Pin", holes: 2, partners: [street], waiting: false }],
    }),
    seam: lines({ seam: [seam] }),
    leaves: (
      placementFeedback({
        ...moved,
        gesture: { ...move, placement: hover({}).hover?.placement ?? null },
      })?.lines ?? []
    ).map(lineText),
  }).toEqual({
    refused: ['Overlaps Market Street on hidden layer "Ada"'],
    piece: 'Overlaps the Tow Truck of Market Street at stud 0, 0 on hidden layer "Ada"',
    landsOn: [
      '4 studs of Baseplate 32 x 32 on hidden layer "Ada" hold it',
      'Lands 3 plates up on Baseplate 32 x 32 on hidden layer "Ada"',
    ],
    loose: ['Stands loose 3 plates up on Baseplate 32 x 32 on hidden layer "Ada", not clipped'],
    bothHidden: [
      '4 studs of custom-modular-pinned and custom-modular-holes on hidden layer "Ada" hold it',
    ],
    oneHidden: [
      '4 studs of custom-modular-holes on hidden layer "Ada" and custom-modular-pinned hold it',
    ],
    twoLayers: [
      '4 studs of custom-modular-pinned on hidden layer "Ada" and custom-modular-holes on hidden layer "Bea" hold it',
    ],
    pins: ['Adds 2 × Technic Pin to join Market Street on hidden layer "Ada"'],
    seam: [
      'Pins meet at 1 of 2 places along custom-modular-pinned on hidden layer "Ada"',
      'its track misses the track of custom-modular-pinned on hidden layer "Ada" by 2 studs along',
    ],
    leaves: ['Unjoins from custom-modular-holes on hidden layer "Ada" (2 joints)'],
  });
});

it("names the piece that is in the way, of the placed model or of the held one, and still says another for a copy of the held model", () => {
  const said = (inTheWay: HoverRefusalHit["inTheWay"], held?: string): string =>
    reasonLine(hitReason({ ...HIT, inTheWay }), held === undefined ? {} : { held });
  const truck = { label: "Tow Truck", instance: 4 };
  const file = { ...HIT.placed, label: "post.ldr" };
  expect([
    said(null),
    said({ of: "placed", ...truck }),
    said({ of: "held", ...truck }),
    said({ of: "placed", label: "Brick 2 x 4", instance: 1 }, "Market Street"),
    said({ of: "held", ...truck }, "Market Street"),
    reasonLine(
      hitReason({ ...HIT, placed: file, inTheWay: { of: "held", label: "Awning", instance: 1 } }),
    ),
  ]).toEqual([
    "Overlaps Market Street",
    "Overlaps the Tow Truck of Market Street",
    "Its Tow Truck overlaps Market Street",
    "Overlaps the Brick 2 × 4 of another Market Street",
    "Its Tow Truck overlaps another Market Street",
    "Its Awning overlaps post",
  ]);
  expect([
    hitReason({ ...HIT, inTheWay: { of: "placed", ...truck } }).subjects,
    hitReason({ ...HIT, inTheWay: { of: "held", ...truck } }).subjects,
  ]).toEqual([
    [
      { kind: "core:placement", id: HIT.placed.id, name: "Market Street" },
      { kind: "core:part", id: "4", name: "Tow Truck" },
    ],
    [
      { kind: "core:placement", id: HIT.placed.id, name: "Market Street" },
      { kind: "lug:held", id: "4", name: "Tow Truck" },
    ],
  ]);
});

it.each([
  {
    name: "held pin holes taking a neighbour's pins",
    placement: { mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])] },
    tone: "mates",
    lines: ["2 pin holes line up flush with custom-modular-pinned, 2 pins go in"],
  },
  {
    name: "held pins going into a neighbour's pin holes",
    placement: { mates: [mate(FRICTION_PIN, [TECHNIC_HOLE], 2, [HOLED])] },
    tone: "mates",
    lines: ["2 pin holes on custom-modular-holes line up flush, 2 pins go in"],
  },
  {
    name: "a pin hole entered by an axle, which is never called a pin",
    placement: { mates: [mate(TECHNIC_HOLE, [AXLE_END], 1, [PINNED])] },
    tone: "mates",
    lines: ["1 pin hole takes 1 axle from custom-modular-pinned"],
  },
  {
    name: "a plain sliding tube with partners of mixed kinds",
    placement: {
      mates: [mate(BAR_TUBE, [FRICTION_PIN, AXLE_END], 2, [PINNED, HOLED])],
    },
    tone: "mates",
    lines: ["2 round sockets take connectors from custom-modular-pinned and custom-modular-holes"],
  },
  {
    name: "a pose lifted onto a baseplate, with an inferred mate",
    placement: {
      pose: { x: 0, z: 0, yPlates: 3, rot: 0 },
      lifted: true,
      restsOn: [BASEPLATE],
      mates: [mate(AXLE_END, [], 1, [], { inferred: 1 })],
    },
    tone: "mates",
    lines: ["1 axle goes in (1 inferred)", "Lands 3 plates up on Baseplate 32 x 32"],
  },
  {
    name: "a model whose own plates take the place of two plates under it, which it offers to lift",
    placement: { lifts: [BASEPLATE, model("Baseplate 32 x 32", 640)] },
    tone: "fits",
    lines: ["Click replaces 2 plates"],
  },
  {
    name: "a refusal naming the model in the way, never the part of it that meets, and a turn that would meet pins",
    placement: {
      accepted: false,
      hit: { ...HIT, partLabel: "" },
      turnBlocksSnap: true,
      turnRot: 3,
      turnMates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])],
    },
    tone: "refused",
    lines: ["Overlaps Market Street", "Turn it to 270° to meet the pins"],
  },
  {
    name: "a precise hover still carrying a magnet, a mate with no joints and a lift of no plates, none of which it claims",
    placement: {
      mode: "precise",
      magnetised: true,
      magnet: { dxLdu: -20, dzLdu: 0, dyPlates: 0, distanceLdu: 20 },
      mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 0, [PINNED])],
      lifted: true,
    },
    tone: "fits",
    lines: [],
  },
  {
    name: "a pose magnetised a stud onto a neighbour's pins",
    placement: {
      magnetised: true,
      magnet: { dxLdu: -20, dzLdu: 0, dyPlates: 0, distanceLdu: 20 },
      mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])],
    },
    tone: "mates",
    lines: [
      "Snapped 1 stud to meet the pins",
      "2 pin holes line up flush with custom-modular-pinned, 2 pins go in",
    ],
  },
  {
    name: "a pose magnetised across and up onto partners of mixed kinds",
    placement: {
      magnetised: true,
      magnet: { dxLdu: 40, dzLdu: 20, dyPlates: 3, distanceLdu: 52 },
      mates: [mate(BAR_TUBE, [FRICTION_PIN, AXLE_END], 1, [HOLED])],
    },
    tone: "mates",
    lines: [
      "Snapped 2 by 1 studs and 3 plates up to mate",
      "1 round socket takes connectors from custom-modular-holes",
    ],
  },
  {
    name: "held empty pin holes snapped onto a neighbour's, joined by the pins the click adds",
    placement: {
      magnetised: true,
      magnet: { dxLdu: -20, dzLdu: 0, dyPlates: 0, distanceLdu: 20 },
      bridges: [
        { pin: "Technic Pin with Friction and Slots", holes: 2, partners: [HOLED], waiting: false },
      ],
    },
    tone: "mates",
    lines: [
      "Snapped 1 stud to mate",
      "Adds 2 × Technic Pin with Friction and Slots to join custom-modular-holes",
    ],
  },
  {
    name: "empty pin holes flush with three neighbours' that no pin fits, which joins nothing",
    placement: {
      bridges: [{ pin: null, holes: 3, partners: [HOLED, PINNED, BASEPLATE], waiting: false }],
    },
    tone: "fits",
    lines: ["Pin holes line up with custom-modular-holes and 2 more, but no pin fits"],
  },
  {
    name: "empty pin holes flush with a neighbour's while the pins that fit them are still loading",
    placement: {
      bridges: [{ pin: null, holes: 2, partners: [HOLED], waiting: true }],
    },
    tone: "fits",
    lines: ["Finding pins to join custom-modular-holes"],
  },
  {
    name: "empty pin holes flush with one neighbour's that no pin fits while another's pins are still loading, which counts no joints",
    placement: {
      bridges: [
        { pin: null, holes: 1, partners: [PINNED], waiting: false },
        { pin: null, holes: 2, partners: [HOLED], waiting: true },
      ],
    },
    tone: "fits",
    lines: [
      "Pin holes line up with custom-modular-pinned, but no pin fits",
      "Finding pins to join custom-modular-holes",
    ],
  },
  {
    name: "a pose resting 4 plates up on a neighbour with neither a mate nor a pin, which stands loose there",
    placement: { pose: { x: 320, z: 0, yPlates: 4, rot: 0 }, restsOn: [PINNED] },
    tone: "fits",
    lines: ["Stands loose 4 plates up on custom-modular-pinned, not clipped"],
  },
  {
    name: "a pose resting on a neighbour and joined only by the pins the click adds, which isn't loose",
    placement: {
      restsOn: [PINNED],
      bridges: [
        { pin: "Technic Pin with Friction and Slots", holes: 2, partners: [HOLED], waiting: false },
      ],
    },
    tone: "mates",
    lines: ["Adds 2 × Technic Pin with Friction and Slots to join custom-modular-holes"],
  },
  {
    name: "a pose resting on a neighbour whose pin holes line up with another's but take no pin, which stands loose",
    placement: {
      restsOn: [PINNED],
      bridges: [{ pin: null, holes: 2, partners: [HOLED], waiting: false }],
    },
    tone: "fits",
    lines: [
      "Pin holes line up with custom-modular-holes, but no pin fits",
      "Stands loose on custom-modular-pinned, not clipped",
    ],
  },
  {
    name: "a settled verdict whose turn probe hasn't settled, which says nothing about turning",
    placement: {
      turnSettled: false,
      turnBlocksSnap: true,
      turnMates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])],
    },
    tone: "fits",
    lines: [],
  },
  {
    name: "stacked stud kinds that read alike as one line counting their distinct joints, no lead line, no partner named and the support named from what it rests on",
    placement: {
      pose: { x: 0, z: 0, yPlates: 3, rot: 0 },
      lifted: true,
      restsOn: [PINNED],
      mates: [
        mate(BRICK_SOCKET, [STUD], 3, [], { jointIds: [0, 1, 2] }),
        mate(PLATE_SOCKET, [STUD], 2, [], { jointIds: [2, 3] }),
      ],
    },
    tone: "mates",
    lines: ["4 studs hold it", "Lands 3 plates up on custom-modular-pinned"],
  },
  {
    name: "a seat engaging fewer of a joint's pegs than the two parts could engage says how many hold it",
    placement: {
      mates: [mate(HIP_SOCKET, [HIP_PEG], 1, [PINNED], { connectors: 1, seatable: 2 })],
    },
    tone: "mates",
    lines: [
      "1 round socket takes 1 round peg from custom-modular-pinned · held by 1 of 2 round pegs",
    ],
  },
  {
    name: "a seat engaging every peg the two parts could engage says nothing more",
    placement: {
      mates: [mate(HIP_SOCKET, [HIP_PEG], 2, [PINNED], { connectors: 2, seatable: 2 })],
    },
    tone: "mates",
    lines: ["2 round sockets take 2 round pegs from custom-modular-pinned"],
  },
  {
    name: "studs held by fewer than the two parts could engage, as in a running bond, say nothing more",
    placement: {
      pose: { x: 0, z: 0, yPlates: 3, rot: 0 },
      lifted: true,
      restsOn: [PINNED],
      mates: [mate(BRICK_SOCKET, [STUD], 4, [], { connectors: 4, seatable: 8 })],
    },
    tone: "mates",
    lines: ["4 studs hold it", "Lands 3 plates up on custom-modular-pinned"],
  },
  {
    name: "kinds that read alike but name different partners as their own lines under the lead line",
    placement: {
      mates: [
        mate(BAR_TUBE, [AXLE_END], 2, [PINNED], { jointIds: [0, 1] }),
        mate(SHORT_TUBE, [AXLE_END], 2, [HOLED], { jointIds: [2, 3] }),
      ],
    },
    tone: "mates",
    lines: [
      "Mates at 4 joints",
      "2 round sockets take 2 axles from custom-modular-pinned",
      "2 round sockets take 2 axles from custom-modular-holes",
    ],
  },
  {
    name: "a turn whose mates name no single kind",
    placement: {
      turnBlocksSnap: true,
      turnRot: 1,
      turnMates: [mate(TECHNIC_HOLE, [FRICTION_PIN, AXLE_END], 2, [PINNED])],
    },
    tone: "fits",
    lines: ["Turn it to 90° to snap here"],
  },
  {
    name: "a wait on part shapes, naming what it waits for and nothing else",
    placement: WAITING,
    view: { hover: { refusal: null, waiting: SHAPES_WAIT, placement: null } },
    tone: "waiting",
    lines: [SHAPES_WAIT],
  },
  {
    name: "a click queued while waiting on part shapes, the wait last",
    placement: WAITING,
    view: { ...QUEUED, hover: { refusal: null, waiting: SHAPES_WAIT, placement: null } },
    tone: "waiting",
    lines: ["Queued at -16, 16", SHAPES_WAIT],
  },
  {
    name: "a click still queued after the pointer moved on to a pose that mates",
    placement: { mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])] },
    view: QUEUED,
    tone: "mates",
    lines: [
      "2 pin holes line up flush with custom-modular-pinned, 2 pins go in",
      "Queued at -16, 16",
    ],
  },
  {
    name: "the held item loading, named by its catalog label, wherever the pointer is",
    placement: {},
    view: { ...LOADING_BASEPLATE, hover: null },
    tone: "waiting",
    lines: ["Loading Baseplate 32 x 32, Green…"],
  },
  {
    name: "a click queued while the held item loads, the queue first and the loading cue last",
    placement: {},
    view: { ...QUEUED, ...LOADING_BASEPLATE, hover: { refusal: null, placement: null } },
    tone: "waiting",
    lines: ["Queued at -16, 16", "Loading Baseplate 32 x 32, Green…"],
  },
  {
    name: "a library pick still loading, named by what was picked",
    placement: {},
    view: {
      mode: "select",
      hover: null,
      pickCue: { name: "3470 Plant Tree Oval 4 x 4 x 6 in Green", failed: false },
    },
    tone: "waiting",
    lines: ["Loading 3470 Plant Tree Oval 4 x 4 x 6 in Green…"],
  },
  {
    name: "a pick that failed to load, saying so at the cursor",
    placement: {},
    view: {
      mode: "select",
      hover: null,
      pickCue: { name: "3470 Plant Tree Oval 4 x 4 x 6 in Green", failed: true },
    },
    tone: "refused",
    lines: ["3470 Plant Tree Oval 4 x 4 x 6 in Green can't be loaded"],
  },
] as const)("states $name", (row) => {
  const { placement, tone, lines } = row;
  const feedback = placementFeedback(hover(placement, "view" in row ? row.view : {}));

  expect({ tone: feedback?.tone, lines: feedback?.lines.map(lineText) }).toEqual({ tone, lines });
});

const MISMATCHED_ROAD = {
  item: null,
  continues: 0,
  level: 0,
  mismatched: 2,
  ends: 0,
  stepped: 0,
  stepPlates: null,
};

const STUD_KIND = { ...FRICTION_PIN, stud: true };

it("keeps a pinned join's verdict over a road that ends against or doesn't line up with its neighbour, says so on its own line, and still warns where only studs hold", () => {
  const snap = { partners: [{ ...MISMATCHED_ROAD, mismatched: 0, ends: 3 }, MISMATCHED_ROAD] };
  const bridges = [{ pin: "Technic Pin", holes: 2, partners: [HOLED], waiting: false }];
  const shown = (placement: Parameters<typeof hover>[0]) => {
    const feedback = placementFeedback(hover(placement, { snap }));
    return {
      tone: feedback?.tone,
      remarks: feedback?.lines.filter((line) => line.kind === "road-issue").length,
    };
  };

  expect({
    pinned: shown({ mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])] }),
    bridged: shown({ bridges }),
    studded: shown({ mates: [mate(TECHNIC_HOLE, [STUD_KIND], 2, [PINNED])] }),
    beside: shown({}),
  }).toEqual({
    pinned: { tone: "mates", remarks: 2 },
    bridged: { tone: "mates", remarks: 2 },
    studded: { tone: "warns", remarks: 2 },
    beside: { tone: "warns", remarks: 2 },
  });
});

function pastStage(view: PlacementView): PlacementView {
  return { ...view, hover: view.hover && { ...view.hover, pastStage: true } };
}

function stageSaid(view: PlacementView) {
  const feedback = placementFeedback(view);
  return {
    tone: feedback?.tone,
    stage: (feedback?.lines ?? []).filter((line) => line.kind === "stage").map(lineText),
  };
}

it("says a held model past the stage's edge is past it whenever it would land, a road that needs attention included, and never over a refusal", () => {
  const past = ["Past the table's edge: the table grows to take it"];

  expect({
    fits: stageSaid(pastStage(hover({}))),
    warns: stageSaid(pastStage(hover({}, { snap: { partners: [MISMATCHED_ROAD] } }))),
    refused: stageSaid(pastStage(hover({ accepted: false, hit: HIT }))),
  }).toEqual({
    fits: { tone: "fits", stage: past },
    warns: { tone: "warns", stage: past },
    refused: { tone: "refused", stage: [] },
  });
});

it("boxes a refusal's hit in its stud cell over the height the held and placed parts share", () => {
  expect(ghostVerdict(hover({ accepted: false, hit: HIT }))).toEqual({
    tone: "refused",
    hit: { minX: 320, minY: 8, minZ: -140, maxX: 340, maxY: 24, maxZ: -120 },
    blockers: [],
    precise: false,
  });
});

it("marks the ghost precise when the hover was searched in precise mode, settled or not", () => {
  const precise = hover({ mode: "precise" });

  expect([
    ghostVerdict(precise),
    ghostVerdict({ ...precise, ghostSettled: true }),
    ghostVerdict(hover({})),
  ]).toEqual([
    { tone: "fits", hit: null, blockers: [], precise: true },
    { tone: null, hit: null, blockers: [], precise: true },
    { tone: "fits", hit: null, blockers: [], precise: false },
  ]);
});

function graded(view: PlacementView) {
  const { tone, lines, ghost } = read(view);
  return { tone, lines, ghost: ghost?.tone };
}

const END_SHORT: Reason = {
  code: "brick-track:end-short",
  subjects: [{ kind: "lug:track-piece", id: "1", name: "Train Track 6 Studs Wide Straight" }],
  count: 1,
};

function shortfall(fields: Partial<SeamShortfall>): SeamShortfall {
  return {
    partner: PINNED,
    pinsMet: 0,
    pinPlaces: 0,
    endsJoined: 0,
    endsMissed: 0,
    missSource: "near",
    missAlongLdu: 0,
    missAsideLdu: 0,
    missPlates: 0,
    ...fields,
  };
}

it("grades a held model whose pins meet only some of a neighbour's pin places, or whose track misses a neighbour's or the laid track, as needing a look on the chip and the ghost, and says how many pins meet along which model and how far the track misses", () => {
  const partly = hover({
    mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 1, [PINNED])],
    seam: [shortfall({ pinsMet: 1, pinPlaces: 2 })],
  });
  const onlyPlace = hover({ seam: [shortfall({ pinPlaces: 1 })] });
  const aside = hover({
    trackEnds: 2,
    trackJoins: 0,
    seam: [shortfall({ endsMissed: 1, missAsideLdu: 20, missPlates: 1 })],
  });
  const short = hover({ trackEnds: 2, trackJoins: 0, trackMiss: [END_SHORT] });

  expect({
    partly: graded(partly),
    onlyPlace: graded(onlyPlace),
    aside: graded(aside),
    short: graded(short),
  }).toEqual({
    onlyPlace: {
      tone: "warns",
      lines: ["Pins meet at 0 of 1 place along custom-modular-pinned"],
      ghost: "warns",
    },
    partly: {
      tone: "warns",
      lines: [
        "1 pin hole lines up flush with custom-modular-pinned, 1 pin goes in",
        "Pins meet at 1 of 2 places along custom-modular-pinned",
      ],
      ghost: "warns",
    },
    aside: {
      tone: "warns",
      lines: [
        "track joins at 0 of 2 ends",
        "its track misses custom-modular-pinned's track by 1 stud aside and 1 plate lower",
      ],
      ghost: "warns",
    },
    short: {
      tone: "warns",
      lines: [
        "track joins at 0 of 2 ends",
        "its track stops 1 stud short of the end of the Train Track 6 Studs Wide Straight it faces",
      ],
      ghost: "warns",
    },
  });
});

it("shows a pinned neighbour's far track miss beside the near miss already shown, and doesn't repeat a miss the near search found", () => {
  const corner = model("my-mils-corner.ldr", 640);
  const view = hover({
    trackEnds: 3,
    trackJoins: 0,
    trackMiss: [END_SHORT],
    seam: [
      shortfall({ partner: null, endsMissed: 1, missAlongLdu: 20, missSource: "near" }),
      shortfall({
        partner: corner,
        endsMissed: 1,
        missAsideLdu: 180,
        missPlates: 4,
        missSource: "pinned",
      }),
    ],
  });

  expect(graded(view)).toEqual({
    tone: "warns",
    lines: [
      "track joins at 0 of 3 ends",
      "its track stops 1 stud short of the end of the Train Track 6 Studs Wide Straight it faces",
      "its track misses my-mils-corner.ldr's track by 9 studs aside and 4 plates lower",
    ],
    ghost: "warns",
  });
});

function trackNames(seam: ReadonlyArray<SeamShortfall>, trackJoins: number) {
  return graded(hover({ trackEnds: 4, trackJoins, seam }));
}

it("names what a held model's joined track ends meet: one neighbour once however many copies of its file it joins, and each of several with its share", () => {
  const straight = model("my-mils-straight.ldr", 640);
  const straightCopy = model("my-mils-straight.ldr", -640);
  expect({
    several: trackNames(
      [
        shortfall({ partner: null, endsJoined: 2 }),
        shortfall({ partner: straight, endsJoined: 1 }),
      ],
      3,
    ),
    oneFile: trackNames(
      [
        shortfall({ partner: straight, endsJoined: 1 }),
        shortfall({ partner: straightCopy, endsJoined: 1 }),
      ],
      2,
    ),
  }).toEqual({
    several: {
      tone: "mates",
      lines: ["track joins at 3 of 4 ends · the laid track (2), my-mils-straight.ldr (1)"],
      ghost: "mates",
    },
    oneFile: {
      tone: "mates",
      lines: ["track joins at 2 of 4 ends · my-mils-straight.ldr"],
      ghost: "mates",
    },
  });
});

function read(view: PlacementView) {
  return {
    tone: placementFeedback(view)?.tone,
    lines: placementFeedback(view)?.lines.map(lineText),
    ghost: ghostVerdict(view),
  };
}

it("reads an unsettled assist hover or a wait on part shapes as neutral, never as precise's refusal, and the settled hover as its verdict", () => {
  const provisional = hover({ accepted: false, hit: HIT, settled: false });
  const settled = hover({ accepted: false, hit: HIT, settled: true });
  const unsettled = hover(WAITING).hover?.placement ?? null;
  const waiting = hover(WAITING, {
    hover: { refusal: null, waiting: SHAPES_WAIT, placement: unsettled },
  });
  expect({
    provisional: read(provisional),
    waiting: read(waiting).ghost,
    settled: read(settled),
  }).toEqual({
    provisional: {
      tone: "pending",
      lines: ["Finding a fit…"],
      ghost: { tone: null, hit: null, blockers: [], precise: false },
    },
    waiting: { tone: null, hit: null, blockers: [], precise: false },
    settled: {
      tone: "refused",
      lines: ["Overlaps Market Street"],
      ghost: {
        tone: "refused",
        hit: { minX: 320, minY: 8, minZ: -140, maxX: 340, maxY: 24, maxZ: -120 },
        blockers: [],
        precise: false,
      },
    },
  });
});

it("outlines what is in the way only on a refused ghost, never on one that fits or is still finding a fit", () => {
  const blocker = { minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 8, maxZ: 640 };
  const outlined = (view: PlacementView) => ghostVerdict(view, [blocker])?.blockers;
  const refusedGroup = (settled: boolean): PlacementView => ({
    ...holdingGroup(null),
    gesture: {
      kind: "move",
      refusal: "Overlaps Market Street",
      placement: hover({ accepted: false, hit: HIT, settled }).hover?.placement ?? null,
      leaves: [],
    },
  });
  expect({
    refused: outlined(hover({ accepted: false, hit: HIT })),
    finding: outlined(hover({ accepted: false, hit: HIT, settled: false })),
    fits: outlined(hover({})),
    group: outlined(holdingGroup("brick-2x4: overlaps 10014-1 Caboose (2001)")),
    groupLands: outlined(holdingGroup(null)),
    groupFinding: outlined(refusedGroup(false)),
    groupRefused: outlined(refusedGroup(true)),
  }).toEqual({
    refused: [blocker],
    finding: [],
    fits: [],
    group: [blocker],
    groupLands: [],
    groupFinding: [],
    groupRefused: [blocker],
  });
});

it("changes nothing when the turn probe settles without finding a snapping turn", () => {
  const probing = hover({
    turnSettled: false,
    mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])],
  });
  const probed = hover({
    turnSettled: true,
    mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])],
  });

  expect(read(probed)).toEqual(read(probing));
});

function holdingGroup(refusal: string | null): PlacementView {
  return {
    ...hover({ magnetised: true, mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])] }),
    mode: "select",
    gesture: { kind: "move", refusal, placement: null, leaves: [] },
  };
}

it.each([
  "brick-2x4: overlaps 10014-1 Caboose (2001)",
  "terrain-module: overlaps another terrain-module",
  "brick-2x4: nothing here to rest on",
])("presents a held group's refusal as it reads, %s, and never a snap or a mate", (refusal) => {
  expect(read(holdingGroup(refusal))).toEqual({
    tone: "refused",
    lines: [refusal],
    ghost: { tone: "refused", hit: null, blockers: [], precise: false },
  });
});

it("tints a held group that would land, says nothing over it, and claims nothing over a box drag or a fill", () => {
  const filling = { ...hover({ accepted: false, hit: HIT }), fillDraft: FILL };
  expect({
    lands: read(holdingGroup(null)),
    boxing: read({ ...holdingGroup(null), gesture: { kind: "box" } }),
    filling: read(filling),
  }).toEqual({
    lands: {
      tone: "fits",
      lines: [],
      ghost: { tone: "fits", hit: null, blockers: [], precise: false },
    },
    boxing: { tone: undefined, lines: undefined, ghost: null },
    filling: { tone: undefined, lines: undefined, ghost: null },
  });
});

it("leads with the distinct joint count when kinds overlap on the same joints, never the per-kind sum, and keeps each kind's own line", () => {
  const overlapping = hover({
    mates: [
      mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED], { jointIds: [7, 9] }),
      mate(BAR_TUBE, [AXLE_END], 2, [PINNED], { jointIds: [7, 9] }),
    ],
  });
  const placement = overlapping.hover?.placement;

  expect({
    joints: placement?.joints,
    perKindSum: placement?.mates.reduce((sum, each) => sum + each.joints, 0),
    lines: placementFeedback(overlapping)?.lines.map(lineText),
  }).toEqual({
    joints: 2,
    perKindSum: 4,
    lines: [
      "Mates at 2 joints",
      "2 pin holes line up flush with custom-modular-pinned, 2 pins go in",
      "2 round sockets take 2 axles from custom-modular-pinned",
    ],
  });
});

it.each([
  { sides: ["near"], plan: false, said: "Street side faces you" },
  { sides: ["far"], plan: false, said: "Street side faces away from you" },
  { sides: ["right"], plan: true, said: "Street side faces right" },
  { sides: ["near"], plan: true, said: "Street side faces down" },
  { sides: ["left", "near"], plan: false, said: "Street sides face left and you" },
] as const)("says which way the held model's street side faces: $said", ({ sides, plan, said }) => {
  const mating = hover({ mates: [mate(TECHNIC_HOLE, [FRICTION_PIN], 2, [PINNED])] }, {});
  const facing = {
    ...mating,
    hover: mating.hover && { ...mating.hover, streetFacing: { sides, plan } },
  };

  expect(read(facing).lines).toEqual([
    "2 pin holes line up flush with custom-modular-pinned, 2 pins go in",
    said,
  ]);
});

it("says the street side's facing while the held model is refused too, after the refusal", () => {
  const refused = hover({ accepted: false, hit: HIT });
  const facing = {
    ...refused,
    hover: refused.hover && {
      ...refused.hover,
      streetFacing: { sides: ["far"], plan: false } as const,
    },
  };

  expect(read(facing).lines).toEqual(["Overlaps Market Street", "Street side faces away from you"]);
});

type RoadPartner = NonNullable<PlacementView["snap"]>["partners"][number];

const FLUSH_PLATE: RoadPartner = {
  item: "ldraw:3811@2",
  continues: 0,
  level: 0,
  mismatched: 0,
  ends: 0,
  stepped: 2,
  stepPlates: null,
};

function besidePlate(
  placement: Partial<PlacementHover>,
  partner: RoadPartner = FLUSH_PLATE,
): PlacementView {
  return hover(placement, {
    snap: { partners: [partner] },
    catalog: [{ id: "ldraw:3811@2", label: "3811 32×32" }],
  });
}

function ridingRails(
  placement: Partial<PlacementHover>,
  rails: { refusal?: string; waiting?: string; couples?: { end: "front" | "rear"; train: string } },
  partner: RoadPartner = FLUSH_PLATE,
): PlacementView {
  const held = besidePlate(placement, partner);
  return {
    ...held,
    hover: held.hover && {
      ...held.hover,
      onRails: true,
      refusal: rails.refusal ?? null,
      waiting: rails.waiting ?? null,
      couples: rails.couples ?? null,
    },
  };
}

it("says the rails answer for a held thing that rides the rails, never a road or plate-edge remark about what lies under the track", () => {
  const tooLong = "Maersk train is longer than this loop of track.";

  expect(read(besidePlate({})).lines).toEqual(["Flush with 3811 32×32 along 2 studs, at a step"]);
  expect(read(ridingRails({}, {}))).toMatchObject({ tone: "fits", lines: ["On the rails"] });
  expect(read(ridingRails({}, {}, MISMATCHED_ROAD))).toMatchObject({
    tone: "fits",
    lines: ["On the rails"],
    ghost: { tone: "fits" },
  });
  expect(read(ridingRails({}, { couples: { end: "rear", train: "Train 1" } })).lines).toEqual([
    "On the rails, couples behind Train 1",
  ]);
  expect(read(ridingRails({ accepted: false, hit: HIT }, {}))).toMatchObject({
    tone: "fits",
    lines: ["On the rails"],
    ghost: { tone: "fits", hit: null },
  });
  expect(read(ridingRails({}, { refusal: tooLong }))).toMatchObject({
    tone: "refused",
    lines: [tooLong],
    ghost: { tone: "refused" },
  });
  expect(read(ridingRails({}, { waiting: "Reading the track" })).tone).toBe("waiting");
});
