import * as v from "valibot";
import { forwardedTo } from "../decode/index.ts";
import {
  Count,
  FiniteNumber,
  Ldu,
  SafeInteger,
  Sha256,
  nonBlankText,
  strictMessage,
} from "./fields.ts";
import {
  PlanFootprintV1,
  PlanObstacleV1,
  PlanRecordV1,
  PlanRectV1,
  PlanTableV1,
} from "./plan-region.ts";

export const BASE_LAYER_ID = 0;
export const LAYER_ID_MAX = 0xffff;
export const CONTRIBUTOR_ID_MAX = 0xffff;
export const GROUP_ID_MAX = 0xffff_ffff;
export const TABLE_TYPE_ID_MAX = 0xffff;
export const TABLE_NUMBER_MAX = 0xffff;
export const OPACITY_PERCENT_MAX = 100;
export const LABEL_MAX_LENGTH = 200;
export const LONG_TEXT_MAX_LENGTH = 4000;
const LAYER_KINDS = ["parts", "notes", "plan"] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];
export const OBSTACLE_KINDS = ["pillar", "door", "power"] as const;
export type ObstacleKind = (typeof OBSTACLE_KINDS)[number];
export const UNSTATED_OBSTACLE_KIND: ObstacleKind = "pillar";
export const AISLE_SIDES = ["public", "crew"] as const;
export type AisleSide = (typeof AISLE_SIDES)[number];

const MONTHS_IN_YEAR = 12;
const FEBRUARY = 2;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const LEAP_EVERY = 4;
const LEAP_SKIP_EVERY = 100;
const LEAP_RESTORE_EVERY = 400;
const ISO_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u;

function idUpTo(max: number, what: string) {
  const message = `must be ${what} id 0-${max}`;
  return v.config(v.pipe(SafeInteger, v.minValue(0, message), v.maxValue(max, message)), {
    abortPipeEarly: true,
  });
}

export const LayerId = idUpTo(LAYER_ID_MAX, "a layer");
export const ContributorId = idUpTo(CONTRIBUTOR_ID_MAX, "a contributor");
export const GroupId = idUpTo(GROUP_ID_MAX, "a group");
export const TableTypeId = idUpTo(TABLE_TYPE_ID_MAX, "a table type");

const TableNumber = v.config(
  v.pipe(
    SafeInteger,
    v.minValue(1, `must be a table number 1-${TABLE_NUMBER_MAX}`),
    v.maxValue(TABLE_NUMBER_MAX, `must be a table number 1-${TABLE_NUMBER_MAX}`),
  ),
  { abortPipeEarly: true },
);

const WholeMm = v.config(
  v.pipe(SafeInteger, v.minValue(1, "must be a whole number of mm, at least 1")),
  { abortPipeEarly: true },
);

export const Label = nonBlankText(LABEL_MAX_LENGTH);
export const LongText = nonBlankText(LONG_TEXT_MAX_LENGTH);

export const Rgb = v.pipe(
  v.string(),
  v.regex(/^#[0-9a-f]{6}$/u, "must be a colour #rrggbb in lowercase hex"),
);

const OpacityPercent = v.config(
  v.pipe(
    SafeInteger,
    v.minValue(0, `must be a percentage 0-${OPACITY_PERCENT_MAX}`),
    v.maxValue(OPACITY_PERCENT_MAX, `must be a percentage 0-${OPACITY_PERCENT_MAX}`),
  ),
  { abortPipeEarly: true },
);

function isLeapYear(year: number): boolean {
  return (
    (year % LEAP_EVERY === 0 && year % LEAP_SKIP_EVERY !== 0) || year % LEAP_RESTORE_EVERY === 0
  );
}

function isCalendarDate(text: string): boolean {
  const groups = ISO_DATE.exec(text)?.groups;
  const year = Number(groups?.["year"]);
  const month = Number(groups?.["month"]);
  const day = Number(groups?.["day"]);
  if (month < 1 || month > MONTHS_IN_YEAR) return false;
  const days = (DAYS_IN_MONTH[month - 1] ?? 0) + (month === FEBRUARY && isLeapYear(year) ? 1 : 0);
  return day >= 1 && day <= days;
}

const IsoDate = v.config(
  v.pipe(
    v.string(),
    v.regex(ISO_DATE, "must be a date YYYY-MM-DD"),
    v.check(isCalendarDate, "is not a calendar date"),
  ),
  { abortPipeEarly: true },
);

interface Identified {
  readonly id: number;
}

function uniqueIds(rows: ReadonlyArray<Identified>): boolean {
  return new Set(rows.map((row) => row.id)).size === rows.length;
}

function ascendingIds(rows: ReadonlyArray<Identified>): boolean {
  for (let i = 1; i < rows.length; i++) {
    const previous = rows[i - 1];
    const current = rows[i];
    if (previous && current && previous.id >= current.id) return false;
  }
  return true;
}

export const LayerRecordV2 = v.strictObject(
  {
    id: LayerId,
    name: Label,
    kind: v.picklist(LAYER_KINDS, `must be ${LAYER_KINDS.map((kind) => `"${kind}"`).join(", ")}`),
    visible: v.boolean(),
    locked: v.boolean(),
    opacity: OpacityPercent,
  },
  strictMessage,
);
export type LayerRecordV2 = v.InferOutput<typeof LayerRecordV2>;

export const BASE_LAYER: LayerRecordV2 = {
  id: BASE_LAYER_ID,
  name: "Parts",
  kind: "parts",
  visible: true,
  locked: false,
  opacity: OPACITY_PERCENT_MAX,
};

export const LayerTableV2 = v.pipe(
  v.array(LayerRecordV2),
  v.check((layers) => uniqueIds(layers), "must not repeat a layer id"),
  v.check(
    (layers) => layers.some((layer) => layer.id === BASE_LAYER_ID && layer.kind === "parts"),
    `must hold the base layer, id ${BASE_LAYER_ID}, as a parts layer`,
  ),
);

export const GroupRecordV2 = v.strictObject(
  {
    id: GroupId,
    name: Label,
    parent: v.exactOptional(GroupId),
    owner: v.exactOptional(ContributorId),
  },
  strictMessage,
);
export type GroupRecordV2 = v.InferOutput<typeof GroupRecordV2>;

function everyParentListed(groups: ReadonlyArray<GroupRecordV2>): boolean {
  const ids = new Set(groups.map((group) => group.id));
  return groups.every((group) => group.parent === undefined || ids.has(group.parent));
}

function noGroupInsideItself(groups: ReadonlyArray<GroupRecordV2>): boolean {
  const parentOf = new Map(groups.map((group) => [group.id, group.parent]));
  const settled = new Set<number>();
  for (const group of groups) {
    const chain = new Set<number>();
    let id: number | undefined = group.id;
    while (id !== undefined && !settled.has(id)) {
      if (chain.has(id)) return false;
      chain.add(id);
      id = parentOf.get(id);
    }
    for (const visited of chain) settled.add(visited);
  }
  return true;
}

export const GroupTableV2 = v.pipe(
  v.array(GroupRecordV2),
  v.minLength(1, "is empty: leave it out instead"),
  v.check((groups) => ascendingIds(groups), "must list group ids in strictly ascending order"),
  v.check((groups) => everyParentListed(groups), "must list every parent group"),
  v.check((groups) => noGroupInsideItself(groups), "must not nest a group inside itself"),
);

export const INVENTORY_CSV_MAX_LENGTH = 1_000_000;

export const InventoryLeftOutV2 = v.strictObject(
  {
    part: nonBlankText(LABEL_MAX_LENGTH),
    color: v.exactOptional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
    quantity: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    kind: v.picklist(["custom", "unmatched", "third-party", "unloaded"]),
  },
  strictMessage,
);
export type InventoryLeftOutV2 = v.InferOutput<typeof InventoryLeftOutV2>;

export const ContributorInventoryV2 = v.strictObject(
  {
    name: nonBlankText(LABEL_MAX_LENGTH),
    csv: v.pipe(
      v.string(),
      v.maxLength(INVENTORY_CSV_MAX_LENGTH, "is longer than 1,000,000 characters"),
    ),
    leftOut: v.exactOptional(v.array(InventoryLeftOutV2)),
  },
  strictMessage,
);
export type ContributorInventoryV2 = v.InferOutput<typeof ContributorInventoryV2>;

export const ContributorRecordV2 = v.strictObject(
  {
    id: ContributorId,
    name: Label,
    color: Rgb,
    inventory: v.exactOptional(ContributorInventoryV2),
  },
  strictMessage,
);
export type ContributorRecordV2 = v.InferOutput<typeof ContributorRecordV2>;

export const ContributorTableV2 = v.pipe(
  v.array(ContributorRecordV2),
  v.minLength(1, "is empty: leave it out instead"),
  v.check((contributors) => uniqueIds(contributors), "must not repeat a contributor id"),
);

export const EventRecordV2 = v.pipe(
  v.strictObject(
    {
      title: v.exactOptional(Label),
      author: v.exactOptional(Label),
      club: v.exactOptional(Label),
      event: v.exactOptional(Label),
      venue: v.exactOptional(Label),
      startDate: v.exactOptional(IsoDate),
      endDate: v.exactOptional(IsoDate),
      comment: v.exactOptional(LongText),
    },
    strictMessage,
  ),
  v.check((event) => Object.keys(event).length > 0, "is empty: leave it out instead"),
  forwardedTo(
    v.partialCheck(
      [["startDate"], ["endDate"]],
      (event) => event.endDate === undefined || event.startDate !== undefined,
      "needs a start date",
    ),
    "endDate",
  ),
  forwardedTo(
    v.partialCheck(
      [["startDate"], ["endDate"]],
      (event) =>
        event.endDate === undefined ||
        event.startDate === undefined ||
        event.startDate <= event.endDate,
      "comes before the start date",
    ),
    "endDate",
  ),
);
export type EventRecordV2 = v.InferOutput<typeof EventRecordV2>;

export const TableTypeRecordV2 = v.strictObject(
  {
    id: TableTypeId,
    name: Label,
    widthMm: WholeMm,
    depthMm: WholeMm,
    heightMm: WholeMm,
    color: Rgb,
    owned: Count,
  },
  strictMessage,
);
export type TableTypeRecordV2 = v.InferOutput<typeof TableTypeRecordV2>;

export const TableTypeTableV2 = v.pipe(
  v.array(TableTypeRecordV2),
  v.minLength(1, "is empty: leave it out instead"),
  v.check((types) => ascendingIds(types), "must list table type ids in strictly ascending order"),
);

export const PlanTableV2 = v.strictObject(
  {
    ...PlanTableV1.entries,
    number: TableNumber,
    type: v.exactOptional(TableTypeId),
    owner: v.exactOptional(ContributorId),
  },
  strictMessage,
);
export type PlanTableV2 = v.InferOutput<typeof PlanTableV2>;

export function tableFitsType(
  table: Pick<PlanTableV2, "rect" | "heightMm">,
  type: Pick<TableTypeRecordV2, "widthMm" | "depthMm" | "heightMm">,
): boolean {
  const { width, depth } = table.rect;
  const along = width === type.widthMm && depth === type.depthMm;
  const across = width === type.depthMm && depth === type.widthMm;
  return table.heightMm === type.heightMm && (along || across);
}

function uniqueNumbers(tables: ReadonlyArray<PlanTableV2>): boolean {
  return new Set(tables.map((table) => table.number)).size === tables.length;
}

function quoted(values: ReadonlyArray<string>): string {
  return values.map((value) => `"${value}"`).join(", ");
}

const ObstacleKindField = v.config(
  v.pipe(
    v.picklist(OBSTACLE_KINDS, `must be ${quoted(OBSTACLE_KINDS)}`),
    v.check(
      (kind) => kind !== UNSTATED_OBSTACLE_KIND,
      `is left out for a ${UNSTATED_OBSTACLE_KIND}`,
    ),
  ),
  { abortPipeEarly: true },
);

const PlanObstacleV2 = v.strictObject(
  { ...PlanObstacleV1.entries, kind: v.exactOptional(ObstacleKindField) },
  strictMessage,
);

const PlanRoomV2 = v.strictObject({ name: v.string(), rect: PlanRectV1 }, strictMessage);

const PlanAisleV2 = v.strictObject(
  {
    ...PlanRoomV2.entries,
    side: v.picklist(AISLE_SIDES, `must be ${quoted(AISLE_SIDES)}`),
    owner: v.exactOptional(ContributorId),
  },
  strictMessage,
);

function listedOrLeftOut<T extends v.GenericSchema>(row: T) {
  return v.exactOptional(v.pipe(v.array(row), v.minLength(1, "is empty: leave it out instead")));
}

const PlanVenueEntries = {
  obstacles: v.array(PlanObstacleV2),
  rooms: listedOrLeftOut(PlanRoomV2),
  aisles: listedOrLeftOut(PlanAisleV2),
};

const TablePair = v.config(
  v.pipe(
    v.strictTuple([TableNumber, TableNumber], "must be a pair of table numbers"),
    v.check(([low, high]) => low < high, "must name two different tables, the lower number first"),
  ),
  { abortPipeEarly: true },
);
export type TablePairV2 = v.InferOutput<typeof TablePair>;

const EndLdu = v.pipe(v.number(), v.finite("must be a finite number of LDU"));

const END_MARKS = ["continues", "dead-end"] as const;
export type EndMark = (typeof END_MARKS)[number];

const MarkedEnd = v.strictObject(
  {
    x: EndLdu,
    z: EndLdu,
    kind: v.picklist(END_MARKS, `must be ${END_MARKS.map((mark) => `"${mark}"`).join(" or ")}`),
  },
  strictMessage,
);
export type MarkedEndV2 = v.InferOutput<typeof MarkedEnd>;

const PIECE_BOX_HALF = 3;

const PieceBox = v.config(
  v.pipe(
    v.strictTuple(
      [EndLdu, EndLdu, EndLdu, EndLdu, EndLdu, EndLdu],
      "must be a piece's box: min x, y, z then max x, y, z in LDU",
    ),
    v.check(
      (box) =>
        box.slice(0, PIECE_BOX_HALF).every((low, i) => low <= (box[i + PIECE_BOX_HALF] ?? low)),
      "must have each minimum at or below its maximum",
    ),
  ),
  { abortPipeEarly: true },
);
export type PieceBoxV2 = v.InferOutput<typeof PieceBox>;

export function comparePieceBoxes(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  for (let i = 0; i < a.length; i++) {
    const order = (a[i] ?? 0) - (b[i] ?? 0);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

export function compareIsolatedLoops(
  a: { readonly pieces: ReadonlyArray<ReadonlyArray<number>> },
  b: { readonly pieces: ReadonlyArray<ReadonlyArray<number>> },
): number {
  const shared = Math.min(a.pieces.length, b.pieces.length);
  for (let i = 0; i < shared; i++) {
    const order = comparePieceBoxes(a.pieces[i] ?? [], b.pieces[i] ?? []);
    if (order !== 0) return order;
  }
  return a.pieces.length - b.pieces.length;
}
type TrackEndPointV2 = Pick<MarkedEndV2, "x" | "z">;

function comparePairs(a: TablePairV2, b: TablePairV2): number {
  return a[0] - b[0] || a[1] - b[1];
}

export function compareEndPoints(a: TrackEndPointV2, b: TrackEndPointV2): number {
  return a.x - b.x || a.z - b.z;
}

function strictlyAscending<T>(rows: ReadonlyArray<T>, compare: (a: T, b: T) => number): boolean {
  for (let i = 1; i < rows.length; i++) {
    const previous = rows[i - 1];
    const current = rows[i];
    if (previous !== undefined && current !== undefined && compare(previous, current) >= 0) {
      return false;
    }
  }
  return true;
}

const IsolatedLoop = v.strictObject(
  {
    pieces: v.pipe(
      v.array(PieceBox),
      v.minLength(1, "must name a piece"),
      v.check(
        (pieces) => strictlyAscending(pieces, comparePieceBoxes),
        "must list each piece once, in ascending order",
      ),
    ),
  },
  strictMessage,
);
const PlanMarkEntries = {
  joinedTables: v.exactOptional(
    v.pipe(
      v.array(TablePair),
      v.minLength(1, "is empty: leave it out instead"),
      v.check(
        (pairs) => strictlyAscending(pairs, comparePairs),
        "must list each pair once, in ascending order",
      ),
    ),
  ),
  markedEnds: v.exactOptional(
    v.pipe(
      v.array(MarkedEnd),
      v.minLength(1, "is empty: leave it out instead"),
      v.check(
        (ends) => strictlyAscending(ends, compareEndPoints),
        "must list each end once, in ascending order of x, then z",
      ),
    ),
  ),
  isolatedLoops: v.exactOptional(
    v.pipe(
      v.array(IsolatedLoop),
      v.minLength(1, "is empty: leave it out instead"),
      v.check(
        (loops) => strictlyAscending(loops, compareIsolatedLoops),
        "must list each loop once, in ascending order",
      ),
    ),
  ),
};

const UNLISTED_JOINED_TABLE = "must join only tables the plan lists";

function pairsAmong(
  pairs: ReadonlyArray<TablePairV2> | undefined,
  listed: ReadonlySet<number>,
): boolean {
  return (pairs ?? []).every(([low, high]) => listed.has(low) && listed.has(high));
}

function tablePositions(count: number): ReadonlySet<number> {
  return new Set(Array.from({ length: count }, (_, i) => i + 1));
}

export const PlanFootprintV2 = v.pipe(
  v.strictObject(
    {
      ...PlanFootprintV1.entries,
      tables: v.pipe(
        v.array(PlanTableV2),
        v.check((tables) => uniqueNumbers(tables), "must not repeat a table number"),
      ),
      ...PlanVenueEntries,
      ...PlanMarkEntries,
    },
    strictMessage,
  ),
  forwardedTo(
    v.partialCheck(
      [["tables"], ["joinedTables"]],
      (footprint) =>
        pairsAmong(footprint.joinedTables, new Set(footprint.tables.map((t) => t.number))),
      UNLISTED_JOINED_TABLE,
    ),
    "joinedTables",
  ),
);

export const PlanRecordV2 = v.strictObject(
  {
    ...PlanRecordV1.entries,
    footprint: v.pipe(
      v.strictObject(
        { ...PlanFootprintV1.entries, ...PlanVenueEntries, ...PlanMarkEntries },
        strictMessage,
      ),
      forwardedTo(
        v.partialCheck(
          [["tables"], ["joinedTables"]],
          (footprint) =>
            pairsAmong(footprint.joinedTables, tablePositions(footprint.tables.length)),
          UNLISTED_JOINED_TABLE,
        ),
        "joinedTables",
      ),
    ),
  },
  strictMessage,
);
export type PlanRecordV2 = v.InferOutput<typeof PlanRecordV2>;

export const PlanRegionRecordV2 = v.strictObject(
  { ...PlanRecordV1.entries, footprint: PlanFootprintV2, layer: LayerId },
  strictMessage,
);
export type PlanRegionRecordV2 = v.InferOutput<typeof PlanRegionRecordV2>;

export const PlanListV2 = v.pipe(
  v.array(PlanRegionRecordV2),
  v.minLength(1, "is empty: leave it out instead"),
);

export const LeftOutPieceV2 = v.strictObject(
  { layout: Label, name: Label, reason: LongText, x: FiniteNumber, z: FiniteNumber },
  strictMessage,
);
export type LeftOutPieceV2 = v.InferOutput<typeof LeftOutPieceV2>;

export const LeftOutListV2 = v.pipe(
  v.array(LeftOutPieceV2),
  v.minLength(1, "is empty: leave it out instead"),
);

export const PixelPoint = v.strictTuple([Count, Count], "must be a pair [x, y] of image pixels");
export type PixelPoint = v.InferOutput<typeof PixelPoint>;

const PositiveMillimetres = v.config(
  v.pipe(
    v.number(),
    v.finite("must be a finite number of mm"),
    v.gtValue(0, "must be more than 0 mm"),
  ),
  { abortPipeEarly: true },
);

export const UnderlayRecordV2 = v.pipe(
  v.strictObject(
    {
      image: Sha256,
      from: PixelPoint,
      to: PixelPoint,
      distanceMm: PositiveMillimetres,
      x: Ldu,
      z: Ldu,
      opacity: OpacityPercent,
      locked: v.boolean(),
    },
    strictMessage,
  ),
  forwardedTo(
    v.partialCheck(
      [["from"], ["to"]],
      ({ from, to }) => from[0] !== to[0] || from[1] !== to[1],
      "is the same pixel as from: two points must differ to set a scale",
    ),
    "to",
  ),
);
export type UnderlayRecordV2 = v.InferOutput<typeof UnderlayRecordV2>;

export const WorldDocumentEntries = {
  layers: LayerTableV2,
  groups: v.exactOptional(GroupTableV2),
  contributors: v.exactOptional(ContributorTableV2),
  plans: v.exactOptional(PlanListV2),
  activePlan: v.exactOptional(Count),
  tableTypes: v.exactOptional(TableTypeTableV2),
  event: v.exactOptional(EventRecordV2),
  underlay: v.exactOptional(UnderlayRecordV2),
  allowThirdParty: v.exactOptional(v.boolean()),
  leftOut: v.exactOptional(LeftOutListV2),
};

export const WorldDocument = v.strictObject(WorldDocumentEntries, strictMessage);
export type WorldDocument = v.InferOutput<typeof WorldDocument>;

export const DEFAULT_WORLD_DOCUMENT: WorldDocument = { layers: [BASE_LAYER] };

export function worldDocument(source: WorldDocument): WorldDocument {
  return {
    layers: source.layers,
    ...(source.groups ? { groups: source.groups } : {}),
    ...(source.contributors ? { contributors: source.contributors } : {}),
    ...(source.plans ? { plans: source.plans } : {}),
    ...(source.activePlan === undefined ? {} : { activePlan: source.activePlan }),
    ...(source.tableTypes ? { tableTypes: source.tableTypes } : {}),
    ...(source.event ? { event: source.event } : {}),
    ...(source.underlay ? { underlay: source.underlay } : {}),
    ...(source.allowThirdParty ? { allowThirdParty: true } : {}),
    ...(source.leftOut ? { leftOut: source.leftOut } : {}),
  };
}

export class WorldDocumentIndex {
  private readonly layers: ReadonlyMap<number, LayerRecordV2>;
  private readonly contributors: ReadonlySet<number>;
  private readonly groups: ReadonlySet<number>;

  constructor(document: Pick<WorldDocument, "layers" | "contributors" | "groups">) {
    this.layers = new Map(document.layers.map((layer) => [layer.id, layer]));
    this.contributors = new Set((document.contributors ?? []).map((contributor) => contributor.id));
    this.groups = new Set((document.groups ?? []).map((group) => group.id));
  }

  layerIssue(id: number, kind: LayerKind): string | null {
    const layer = this.layers.get(id);
    if (!layer) return `names layer ${id}, which the manifest doesn't list`;
    return layer.kind === kind
      ? null
      : `names layer ${id}, a ${layer.kind} layer, not a ${kind} one`;
  }

  ownerIssue(id: number): string | null {
    return this.contributors.has(id)
      ? null
      : `names contributor ${id}, whom the manifest doesn't list`;
  }

  groupIssue(id: number): string | null {
    return this.groups.has(id) ? null : `names group ${id}, which the manifest doesn't list`;
  }
}

export function plansOnPlanLayers(document: Pick<WorldDocument, "layers" | "plans">): boolean {
  const index = new WorldDocumentIndex({ layers: document.layers });
  return (document.plans ?? []).every((plan) => index.layerIssue(plan.layer, "plan") === null);
}

export function documentOwners(
  document: Pick<WorldDocument, "groups" | "plans">,
): ReadonlyArray<number> {
  const owners: number[] = [];
  for (const group of document.groups ?? [])
    if (group.owner !== undefined) owners.push(group.owner);
  for (const plan of document.plans ?? []) {
    for (const table of plan.footprint.tables)
      if (table.owner !== undefined) owners.push(table.owner);
    for (const aisle of plan.footprint.aisles ?? []) {
      if (aisle.owner !== undefined) owners.push(aisle.owner);
    }
  }
  return owners;
}

export function ownersListed(
  document: Pick<WorldDocument, "contributors">,
  owners: ReadonlyArray<number>,
): boolean {
  const listed = new Set((document.contributors ?? []).map((contributor) => contributor.id));
  return owners.every((owner) => listed.has(owner));
}

export function activePlanListed(document: Pick<WorldDocument, "plans" | "activePlan">): boolean {
  return document.activePlan === undefined || document.activePlan < (document.plans?.length ?? 0);
}

export function typedTablesFit(document: Pick<WorldDocument, "plans" | "tableTypes">): boolean {
  const types = new Map((document.tableTypes ?? []).map((type) => [type.id, type]));
  return (document.plans ?? []).every((plan) =>
    plan.footprint.tables.every((table) => {
      const type = table.type === undefined ? undefined : types.get(table.type);
      return table.type === undefined || (type !== undefined && tableFitsType(table, type));
    }),
  );
}
