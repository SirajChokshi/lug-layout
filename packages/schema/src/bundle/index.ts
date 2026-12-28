import {
  compareExactRational,
  exactRational,
  isCanonicalExactDecimalText,
  isCanonicalExactRationalText,
  parseExactRational,
  pose16,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  zeta16,
  type ExactRational,
  type Zeta16,
} from "@brr/math";
import * as v from "valibot";
import { BlueBrickRelayQuery } from "../bluebrick/index.ts";
import { COMPILER_WIRE } from "../compiler-wire/index.ts";
import { NO_REMEDIES, Reason, Remedy, Subject } from "../outcome/index.ts";
import { NO_ELEMENT_FAMILY } from "./element-existence.ts";
import { LevelCrossingFacts, PlanOutline, PlanRing } from "./level-crossing.ts";
import * as vehicleSchema from "./vehicle.generated.ts";

const MATRIX_FLOATS = 12;
const STUD_PHASES = 20;
const BITS_PER_WORD = 32;
export const EMPTY_COLUMN = -1;
export const ALPHA_OPAQUE = 255;

const Finite = v.pipe(v.number(), v.finite());
const Integer = v.pipe(v.number(), v.integer());
const Count = v.pipe(Integer, v.minValue(0));
const StudPhase = v.pipe(Integer, v.minValue(0), v.maxValue(STUD_PHASES - 1));
const IntegerString = v.pipe(v.string(), v.regex(/^-?\d+$/u));
const Zeta16Coefficients = v.pipe(v.array(IntegerString), v.length(ZETA16_COEFFICIENT_COUNT));
const Matrix = v.pipe(v.array(Finite), v.length(MATRIX_FLOATS));

export const ExactDecimalText = v.pipe(
  v.string(),
  v.check(
    (text) => isCanonicalExactDecimalText(text),
    "must be an exact decimal written canonically",
  ),
  v.description(
    "an exact decimal in LDU, written canonically: an optional minus, the integer digits, and a fractional part with no trailing zeros; read with @brr/math parseExactDecimal",
  ),
);
export type ExactDecimalText = v.InferOutput<typeof ExactDecimalText>;

const exactRationalReduced = v.check(
  (text: unknown) => isCanonicalExactRationalText(text),
  "must be a reduced exact rational",
);
const exactRationalEntries = { numerator: v.string(), denominator: v.string() };
const EXACT_RATIONAL_DESCRIPTION =
  "an exact rational as decimal integer strings: the numerator carries the sign, the denominator is positive and shares no factor with it; read with @brr/math parseExactRational";

export const ExactRationalText = v.pipe(
  v.unknown(),
  exactRationalReduced,
  v.object(exactRationalEntries),
  v.description(EXACT_RATIONAL_DESCRIPTION),
);
export type ExactRationalText = v.InferOutput<typeof ExactRationalText>;

const CompilerExactRational = v.pipe(
  v.unknown(),
  exactRationalReduced,
  v.strictObject(exactRationalEntries),
  v.description(EXACT_RATIONAL_DESCRIPTION),
);

export function encodeZeta16(value: Zeta16): string[] {
  return value.map((coefficient) => coefficient.toString());
}

export function decodeZeta16(coefficients: ReadonlyArray<string>): Zeta16 {
  return zeta16(coefficients.map((coefficient) => BigInt(coefficient)));
}

export const Sha256Hex = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/u));
export type Sha256Hex = v.InferOutput<typeof Sha256Hex>;

export const Vec3 = v.tuple([Finite, Finite, Finite]);
export type Vec3 = v.InferOutput<typeof Vec3>;

const boundsEntries = { min: Vec3, max: Vec3 };
const Bounds = v.object(boundsEntries);

export const CUSTOM_PART_NAMESPACE = "custom:";

export function isCustomPartId(partId: string): boolean {
  return partId.startsWith(CUSTOM_PART_NAMESPACE);
}

export const PartRole = v.picklist(["ground", "road", "track", "wall", "roof", "detail", "model"]);
export type PartRole = v.InferOutput<typeof PartRole>;

const DisplayColor = v.object({ ldraw: Integer, source: v.string() });
type DisplayColor = v.InferOutput<typeof DisplayColor>;

export const ProducedColors = v.object({
  rebrickable: v.string(),
  colors: v.array(v.object({ ldraw: Integer, elements: v.array(v.string()) })),
});
export type ProducedColors = v.InferOutput<typeof ProducedColors>;

export const TrackEnd = v.object({
  marker: v.string(),
  xStuds: Finite,
  zStuds: Finite,
  headingSteps: Integer,
  headingResidualDegrees: Finite,
  toleranceLdu: Finite,
  fieldSearch: v.nullable(v.object({ bestResidualLdu: Finite, solutionCount: Count })),
  fieldCertified: v.boolean(),
  coefficients: v.nullable(Zeta16Coefficients),
});
export type TrackEnd = v.InferOutput<typeof TrackEnd>;

export const PoseStatus = v.picklist(["certified", "unverified"]);
export type PoseStatus = v.InferOutput<typeof PoseStatus>;

export const PieceKind = v.picklist(["straight", "curve", "switch", "crossing"]);
export type PieceKind = v.InferOutput<typeof PieceKind>;

const THIRD_PARTY_SOURCE = /^thirdparty-[a-z0-9-]+$/u;

export const ThirdPartySourceId = v.custom<`thirdparty-${string}`>(
  (input) => typeof input === "string" && THIRD_PARTY_SOURCE.test(input),
  'must be a third-party source id, "thirdparty-" and a vendor name',
);
export type ThirdPartySourceId = v.InferOutput<typeof ThirdPartySourceId>;

const NAMED_TRACK_SYSTEM = /^ldraw:[^\s:]+$/u;

export const NamedTrackSystem = v.pipe(
  v.custom<`ldraw:${string}`>(
    (input) => typeof input === "string" && NAMED_TRACK_SYSTEM.test(input),
    'must be the id of the LDraw piece the system is named after, "ldraw:" and a part',
  ),
  v.description(
    "the class of catalog pieces whose ends interlock, named after its first straight in palette order, or its first piece when it has none",
  ),
);
export type NamedTrackSystem = v.InferOutput<typeof NamedTrackSystem>;

const CUSTOM_TRACK_SYSTEM = /^custom:\S(?:.*\S)?$/u;

const CustomTrackSystem = v.pipe(
  v.custom<`custom:${string}`>(
    (input) => typeof input === "string" && CUSTOM_TRACK_SYSTEM.test(input),
    'must be a custom part id, "custom:" and the part',
  ),
  v.description(
    "a system read at import from a user's own parts, named after its first straight, or its first piece; never in a published file",
  ),
);

const TrackSystem = v.union([NamedTrackSystem, ThirdPartySourceId, CustomTrackSystem]);
type TrackSystem = v.InferOutput<typeof TrackSystem>;

export const ThirdPartyProvenance = v.object({
  source: ThirdPartySourceId,
  vendor: v.pipe(v.string(), v.minLength(1)),
});
export type ThirdPartyProvenance = v.InferOutput<typeof ThirdPartyProvenance>;

const TrackEndFace = v.pipe(
  v.object({
    from: ExactRationalText,
    to: ExactRationalText,
    status: PoseStatus,
    provenance: v.optional(
      v.pipe(
        v.string(),
        v.description(
          "where the face was measured, when not by the pipeline: an import names the user's own part it measured, by its custom: id",
        ),
      ),
    ),
  }),
  v.description(
    "the end face this connector shows, across the end in LDU from the track centreline at the end, inner side (toward the curve's centre) first: measured from the part's own end-face polygons and identified to sixteenths within 0.0005 LDU per coordinate; unverified until verify-ldraw-facts records it",
  ),
);
type TrackEndFace = v.InferOutput<typeof TrackEndFace>;

const RailColorReason = v.pipe(
  v.strictObject({
    kind: v.literal("mixed-heads"),
    colors: v.array(v.nullable(Integer)),
  }),
  v.description(
    "why an end's rail colour isn't measured: the polygons at the top of its end face are drawn in these colours (null for one with no colour), and not exactly one of them is a contact colour",
  ),
);
const TrackConnector = v.pipe(
  v.object({
    coefficients: Zeta16Coefficients,
    heading: Integer,
    status: PoseStatus,
    residualLdu: Finite,
    railPart: v.optional(v.nullable(v.string())),
    railColor: v.optional(
      v.pipe(
        v.nullable(Integer),
        v.description(
          "the LDraw colour its rail heads are drawn in on its end face, 16 when they take the part's own colour: the one colour at the top of the face, or the one contact colour among several there; null when no rail head is read there, or when the top holds several colours and not exactly one is a contact colour",
        ),
      ),
    ),
    railColorReason: v.optional(RailColorReason),
    endFace: v.optional(TrackEndFace),
  }),
  v.transform((connector) => ({
    ...connector,
    pose: pose16(decodeZeta16(connector.coefficients), connector.heading),
  })),
);
type TrackConnector = v.InferOutput<typeof TrackConnector>;

const straightSegmentEntries = { kind: v.literal("straight"), lengthLdu: Finite };
const arcSegmentEntries = { kind: v.literal("arc"), radiusLdu: Finite, sweepRadians: Finite };

export const TrackPathSegment = v.variant("kind", [
  v.object(straightSegmentEntries),
  v.object(arcSegmentEntries),
]);
export type TrackPathSegment = v.InferOutput<typeof TrackPathSegment>;

const TrackRoute = v.object({
  from: Count,
  to: Count,
  lengthLdu: Finite,
  segments: v.array(TrackPathSegment),
});
type TrackRoute = v.InferOutput<typeof TrackRoute>;

export const TrackPartFrame = v.object({ xLdu: Finite, zLdu: Finite, headingHalfSteps: Integer });
export type TrackPartFrame = v.InferOutput<typeof TrackPartFrame>;

export const LdrawHelpPose = v.pipe(
  v.object({
    kind: v.literal("ldraw-help"),
    file: v.pipe(v.string(), v.minLength(1)),
    line: v.pipe(Integer, v.minValue(1)),
    text: v.pipe(v.string(), v.minLength(1)),
    sha256: Sha256Hex,
  }),
  v.description(
    "a curve's exit taken as LDraw's own value: the arc about the rotation point its part file's !HELP line gives, certified from that line of the pinned file rather than by the field test",
  ),
);
export type LdrawHelpPose = v.InferOutput<typeof LdrawHelpPose>;

const trackPieceSizeEntries = {
  straightStuds: v.nullable(Count),
  turnSteps: v.nullable(Count),
  radiusStuds: v.nullable(Count),
};

export const TrackPieceSize = v.pipe(
  v.object(trackPieceSizeEntries),
  v.description(
    "a piece's size from its exact connector poses: the whole studs end to end of its first all-straight route, the sixteenths of a turn between its first two connectors, and its first arc's radius in studs; each null where the piece has none",
  ),
);
export type TrackPieceSize = v.InferOutput<typeof TrackPieceSize>;

export const TrackPiece = v.pipe(
  v.object({
    id: v.string(),
    part: v.string(),
    title: v.string(),
    kind: PieceKind,
    system: TrackSystem,
    joinClass: v.literal("lego-train"),
    status: PoseStatus,
    connectors: v.array(TrackConnector),
    routes: v.array(TrackRoute),
    size: TrackPieceSize,
    partFrame: TrackPartFrame,
    railTopY: v.optional(
      v.pipe(
        ExactDecimalText,
        v.description(
          "the measured top of the piece's identified rail head in the piece's own LDraw frame (−Y up); absent when the piece's ends identify to no rail profile",
        ),
      ),
    ),
    undersideLdu: v.optional(
      v.pipe(
        Finite,
        v.description(
          "how far the piece's own origin sits above its underside, the height the layout's end plates are measured from",
        ),
      ),
    ),
    form: v.optional(
      v.pipe(
        v.object({ others: v.pipe(v.array(v.string()), v.minLength(1)), setRoute: Count }),
        v.description(
          "this piece is one position of a part with a moving member, such as a switch's tongue: the ids of the pieces that are its other positions, and the index of the one route this position sets. Read from the part files, which place the same sub-files in another pose, and from which route's rails each position's rail heads cover better; a piece without it has no positions",
        ),
      ),
    ),
    riseLdu: v.optional(
      v.pipe(Finite, v.description("the piece's own height from its underside to its top")),
    ),
    thirdParty: v.optional(ThirdPartyProvenance),
    poseSource: v.optional(LdrawHelpPose),
    railJoint: v.optional(v.literal(true)),
  }),
  v.check(
    (piece) =>
      piece.routes.every(
        (route) =>
          route.from !== route.to &&
          route.from < piece.connectors.length &&
          route.to < piece.connectors.length,
      ),
    "every route must join two different connectors of its piece",
  ),
  v.check(
    (piece) => piece.form === undefined || piece.form.setRoute < piece.routes.length,
    "a position must set one of its piece's routes",
  ),
);
export type TrackPiece = v.InferOutput<typeof TrackPiece>;

const FacePoint = v.tuple([ExactRationalText, ExactRationalText]);

export const TrackInterlock = v.pipe(
  v.object({
    faces: v.array(v.array(v.tuple([FacePoint, FacePoint, FacePoint]))),
    ends: v.array(
      v.object({
        system: TrackSystem,
        face: Count,
        bands: v.array(v.object({ from: ExactRationalText, to: ExactRationalText })),
      }),
    ),
  }),
  v.description(
    "each LDraw system's end faces, as exact regions (across the end, height) in the frame of the sub-file that holds them, and the rail bands read on them; an imported piece whose end matches one exactly, with its bands within 0.0005 LDU, belongs to that system",
  ),
);
export type TrackInterlock = v.InferOutput<typeof TrackInterlock>;

export const PlacedCatalogTrack = v.pipe(
  v.object({
    part: v.string(),
    pieces: v.array(
      v.object({
        part: v.string(),
        matrix: v.pipe(v.array(ExactDecimalText), v.length(12)),
      }),
    ),
  }),
  v.description(
    "a library part whose own file places catalog track pieces, each with its exact y-up row-major 3×4 matrix in the part's frame, read from the part's placement tree; a model reads the part as those pieces, exactly as if its file placed them directly",
  ),
);
export type PlacedCatalogTrack = v.InferOutput<typeof PlacedCatalogTrack>;

export const RailRides = v.strictObject({
  railPart: v.string(),
  ends: v.array(v.array(v.string())),
});
export type RailRides = v.InferOutput<typeof RailRides>;

export const TrackCatalog = v.pipe(
  v.object({
    n: v.literal(ZETA16_ORDER),
    pieces: v.array(TrackPiece),
    interlock: v.optional(TrackInterlock),
    placedBy: v.optional(v.array(PlacedCatalogTrack)),
    contactColors: v.optional(
      v.pipe(
        v.array(Integer),
        v.description(
          "the LDraw colours the pinned LDConfig.ldr names electric contacts; a rail drawn in one carries power",
        ),
      ),
    ),
    railRides: v.optional(
      v.pipe(
        v.array(RailRides),
        v.description(
          "the pinned library's railway wheelsets that ride each rail's heads, from the track gate; a connector's railPart names its rail",
        ),
      ),
    ),
  }),
  v.check(
    (catalog) =>
      catalog.pieces.every(
        (piece) =>
          piece.thirdParty !== undefined ||
          catalog.pieces.some(
            (named) => named.id === piece.system && named.system === piece.system,
          ),
      ),
    "every LDraw track system must be named after one of its own pieces",
  ),
  v.check(
    (catalog) =>
      catalog.pieces.every((piece) =>
        (piece.form?.others ?? []).every((id) =>
          catalog.pieces.some(
            (other) =>
              other.id === id &&
              other.form?.others.includes(piece.id) === true &&
              other.form.setRoute !== piece.form?.setRoute,
          ),
        ),
      ),
    "every position's other positions must be pieces of the catalog that name it back and set another route",
  ),
);
export type TrackCatalog = v.InferOutput<typeof TrackCatalog>;

const REBRICKABLE_THEME_BRUSH = /^rebrickable-theme:\d+$/u;

export const TrackBrushId = v.union([
  v.custom<`rebrickable-theme:${number}`>(
    (input) => typeof input === "string" && REBRICKABLE_THEME_BRUSH.test(input),
    'must be "rebrickable-theme:" and a Rebrickable theme id, or a third-party source id',
  ),
  ThirdPartySourceId,
]);
export type TrackBrushId = v.InferOutput<typeof TrackBrushId>;

export function rebrickableThemeBrushId(theme: number): TrackBrushId {
  return `rebrickable-theme:${theme}`;
}

const TrackBrushColor = v.object({
  ldraw: Integer,
  pieces: v.array(v.string()),
});
type TrackBrushColor = v.InferOutput<typeof TrackBrushColor>;

export const TrackBrush = v.pipe(
  v.object({
    id: TrackBrushId,
    name: v.pipe(v.string(), v.minLength(1)),
    aliases: v.array(v.string()),
    systems: v.array(TrackSystem),
    colors: v.array(TrackBrushColor),
    thirdParty: v.optional(ThirdPartyProvenance),
    source: v.string(),
  }),
  v.check(
    (brush) => new Set(brush.colors.map((color) => color.ldraw)).size === brush.colors.length,
    "a brush lists each colour once",
  ),
  v.description(
    "a track category the track tool draws with and the library filters by: a product line named in pipeline data, the catalog systems its sets hold, and each colour its pieces were made in with the pieces made in it, the straight's display colour first; it never changes how track joins",
  ),
);
export type TrackBrush = v.InferOutput<typeof TrackBrush>;

const TrackBrushes = v.pipe(
  v.array(TrackBrush),
  v.check(
    (brushes) => new Set(brushes.map((brush) => brush.id)).size === brushes.length,
    "every brush has its own id",
  ),
  v.check((brushes) => {
    const systems = brushes.flatMap((brush) => brush.systems);
    return new Set(systems).size === systems.length;
  }, "a track system belongs to one brush"),
);
type TrackBrushes = v.InferOutput<typeof TrackBrushes>;

const TrackGate = v.pipe(
  v.object({
    railwayWheelsets: v.array(v.object({ part: v.string(), wheelset: Count })),
    endFaceParts: v.optional(v.array(v.string())),
    unsurveyedParts: v.optional(v.array(v.string())),
    subplacements: v.optional(v.array(v.unknown())),
    looseRails: v.optional(v.array(v.string())),
  }),
  v.description(
    "the railway wheelsets of the bundle closure, by part and wheelset index; a part is track when one rides an end's rail heads, read from that part's own compiled rolling surfaces. endFaceParts lists every pinned library part whose own geometry has an end face, and unsurveyedParts every one the survey could not read: an import tries those, and every custom part, as track",
  ),
);
type TrackGate = v.InferOutput<typeof TrackGate>;

export const BundleSource = v.object({
  kind: v.literal("github-mirror"),
  repo: v.string(),
  commit: v.string(),
  root: v.string(),
});
export type BundleSource = v.InferOutput<typeof BundleSource>;

export const LibraryEndFaces = v.strictObject({
  ldraw: BundleSource,
  rule: v.string(),
  surveyed: Count,
  parts: v.array(v.string()),
  unreadable: v.array(v.strictObject({ part: v.string(), error: v.string() })),
  placed: v.array(PlacedCatalogTrack),
  subplacements: v.optional(v.array(v.unknown())),
  looseRails: v.optional(v.array(v.string())),
  refusals: v.optional(v.array(v.strictObject({ part: v.string(), reason: v.string() }))),
});
export type LibraryEndFaces = v.InferOutput<typeof LibraryEndFaces>;

export const LibraryMoves = v.strictObject({
  ldraw: BundleSource,
  rule: v.string(),
  surveyed: Count,
  moves: v.array(v.strictObject({ part: v.string(), movedTo: v.string() })),
});
export type LibraryMoves = v.InferOutput<typeof LibraryMoves>;

export const LibrarySeats = v.strictObject({
  rule: v.string(),
  unplaceable: v.array(v.string()),
});
export type LibrarySeats = v.InferOutput<typeof LibrarySeats>;

export const LibraryPins = v.strictObject({
  rule: v.string(),
  joining: v.array(v.string()),
});
export type LibraryPins = v.InferOutput<typeof LibraryPins>;

const modelSectionEntries = {
  name: v.string(),
  title: v.string(),
  author: v.string(),
  license: v.nullable(v.string()),
  ldrawOrg: v.nullable(v.string()),
};
export const ModelSection = v.object(modelSectionEntries);
export type ModelSection = v.InferOutput<typeof ModelSection>;
const CompilerSection = v.strictObject(modelSectionEntries);

function modelLatticeEntries<TBounds extends v.GenericSchema>(aabb: TBounds) {
  return {
    phase: v.tuple([StudPhase, StudPhase]),
    phaseLayerY: Finite,
    phaseLayerStuds: Count,
    phaseLayerAgreeing: Count,
    aabb,
    framed: v.exactOptional(v.literal(true)),
    seatOffset: v.pipe(
      v.exactOptional(v.tuple([Finite, Finite])),
      v.description(
        "the rigid x and z move, in LDU, that puts the model's own seating connectors on the stud lattice when its file's origin doesn't: its anti-studs at its underside, else its lowest upright studs, voted within the 0.0005 LDU identification residual. Every instance, cell and glyph of the model is in that moved frame; left out when the model needs no move",
      ),
    ),
  };
}
const ModelLattice = v.object(modelLatticeEntries(Bounds));
type ModelLattice = v.InferOutput<typeof ModelLattice>;
const CompilerLattice = v.strictObject(modelLatticeEntries(v.strictObject(boundsEntries)));

const InlinePartResolution = v.object({
  inline: v.string(),
  official: v.string(),
  maxMeasuredDistanceLdu: Finite,
});

export const NotDrawnSection = v.variant("kind", [
  v.object({
    kind: v.literal("looseGeometry"),
    section: v.string(),
    triangles: Count,
    quads: Count,
    reason: v.string(),
  }),
  v.object({
    kind: v.literal("customPart"),
    section: v.string(),
    instances: v.optional(Count),
    colors: v.optional(v.array(v.object({ color: Integer, instances: Count }))),
    reason: v.string(),
  }),
]);
export type NotDrawnSection = v.InferOutput<typeof NotDrawnSection>;

const CellGridSize = v.tuple([Count, Count]);
const ColumnPlates = v.pipe(Integer, v.minValue(EMPTY_COLUMN));

function cellCount([width, depth]: readonly [number, number]): number {
  return width * depth;
}

function footingListedInOrder(
  instance: ReadonlyArray<number>,
  cell: ReadonlyArray<number>,
): boolean {
  if (instance.length !== cell.length) return false;
  for (let k = 1; k < instance.length; k++) {
    const previous = instance[k - 1] ?? 0;
    const current = instance[k] ?? 0;
    if (current < previous || (current === previous && (cell[k] ?? 0) <= (cell[k - 1] ?? 0))) {
      return false;
    }
  }
  return true;
}

const InstanceFooting = v.pipe(
  v.object({ instance: v.array(Count), cell: v.array(Count) }),
  v.check(
    ({ instance, cell }) => footingListedInOrder(instance, cell),
    "the footing pairs are not listed once each by instance and then by cell",
  ),
);

export const PART_CELL_BOX_INTS = 6;

const ModelFilePartCells = v.pipe(
  v.object({
    cell: v.array(Count),
    instance: v.array(Count),
    boxes: v.array(Integer),
    surfaceVertices: v.optional(v.string()),
    surfaceIndices: v.optional(v.string()),
    surfaceMeshes: v.optional(v.string()),
    surfaceInstanceMesh: v.optional(v.string()),
    surfaceInstanceMatrix: v.optional(v.string()),
    aims: v.optional(v.array(Integer)),
  }),
  v.check(
    ({ cell, aims }) =>
      aims === undefined ||
      (aims.length % 2 === 0 &&
        aims.every((value, k) => k % 2 === 1 || (value >= 0 && value < cell.length))),
    "the part aims are not entry and level pairs",
  ),
  v.check(
    ({ cell, instance, boxes }) =>
      instance.length === cell.length && boxes.length === cell.length * PART_CELL_BOX_INTS,
    "the part cell arrays disagree on their entry count",
  ),
  v.check((cells) => {
    const packed = [
      cells.surfaceVertices,
      cells.surfaceIndices,
      cells.surfaceMeshes,
      cells.surfaceInstanceMesh,
      cells.surfaceInstanceMatrix,
    ];
    return (
      packed.every((field) => field === undefined) || packed.every((field) => field !== undefined)
    );
  }, "the part surfaces are only partly given"),
  v.check(
    ({ boxes }) =>
      Array.from({ length: boxes.length / PART_CELL_BOX_INTS }, (_, k) => k).every((k) => {
        const at = k * PART_CELL_BOX_INTS;
        return (
          (boxes[at] ?? 0) < (boxes[at + 3] ?? 0) &&
          (boxes[at + 1] ?? 0) < (boxes[at + 4] ?? 0) &&
          (boxes[at + 2] ?? 0) < (boxes[at + 5] ?? 0)
        );
      }),
    "a part cell box is empty",
  ),
);
type ModelFilePartCells = v.InferOutput<typeof ModelFilePartCells>;

const FieldStuds = v.pipe(
  v.nullable(v.tuple([Count, Count])),
  v.description(
    "the studs wide and deep of the field the model stands on: the span of its lowest layer of upright studs when that layer gives its lattice, else the span of the cells that rest on the table; null when no cell rests, as for a train on its wheels",
  ),
);

const SiteVec3 = v.pipe(v.tuple([Finite, Finite, Finite]), v.readonly());

export const UnseatableConnectors = v.object({
  sites: v.array(
    v.object({
      male: v.boolean(),
      origin: SiteVec3,
      axis: SiteVec3,
      caps: Count,
      slide: v.boolean(),
      group: v.optional(v.string()),
      sections: v.array(v.object({ code: Count, size: Finite, length: Finite })),
    }),
  ),
});
export type UnseatableConnectors = v.InferOutput<typeof UnseatableConnectors>;

export const ModelFileCells = v.pipe(
  v.object({
    origin: v.tuple([Finite, Finite]),
    size: CellGridSize,
    bottomY: Finite,
    footprint: v.array(Count),
    flat: v.array(Count),
    unenclosed: v.optional(v.array(Count), []),
    columnBottom: v.array(ColumnPlates),
    columnTop: v.array(ColumnPlates),
    footing: InstanceFooting,
    partCells: v.optional(ModelFilePartCells),
    unseatable: v.optional(UnseatableConnectors),
    fieldStuds: v.optional(FieldStuds, null),
  }),
  v.check(
    ({ size, footprint, flat }) => [...footprint, ...flat].every((cell) => cell < cellCount(size)),
    "a footprint cell lies outside the cell grid",
  ),
  v.check(
    ({ footprint, unenclosed }) => unenclosed.every((cell) => footprint.includes(cell)),
    "an unenclosed cell is not a footprint cell",
  ),
  v.check(
    ({ size, columnBottom, columnTop }) =>
      columnBottom.length === cellCount(size) && columnTop.length === cellCount(size),
    "the column arrays do not cover the cell grid",
  ),
  v.check(
    ({ size, footing }) => footing.cell.every((cell) => cell < cellCount(size)),
    "a footing cell lies outside the cell grid",
  ),
  v.check(
    ({ size, partCells, columnTop }) =>
      (partCells?.cell ?? []).every(
        (cell) => cell < cellCount(size) && columnTop[cell] !== EMPTY_COLUMN,
      ),
    "a part cell lies outside the cell grid or in an empty column",
  ),
);
export type ModelFileCells = v.InferOutput<typeof ModelFileCells>;

const ModelFileCover = v.pipe(
  v.object({
    studs: Count,
    coveredStuds: Count,
    keptOpenBelow: Count,
    visibleBits: v.array(Count),
    cells: v.nullable(ModelFileCells),
  }),
  v.check(
    ({ studs, visibleBits }) => visibleBits.length === Math.ceil(studs / BITS_PER_WORD),
    "the visible-stud bitset does not match the stud count",
  ),
);
type ModelFileCover = v.InferOutput<typeof ModelFileCover>;

const BundleModelCover = v.object({
  studs: Count,
  coveredStuds: Count,
  keptOpenBelow: Count,
  cells: v.nullable(
    v.object({
      footprintCells: Count,
      fieldStuds: v.optional(FieldStuds, null),
      flatCells: Count,
      restY: Finite,
      size: CellGridSize,
      heightPlates: ColumnPlates,
    }),
  ),
});
type BundleModelCover = v.InferOutput<typeof BundleModelCover>;

const ModelOrigin = v.picklist(["omr", "generated"]);
type ModelOrigin = v.InferOutput<typeof ModelOrigin>;

export const ModelSet = v.object({
  name: v.string(),
  year: Integer,
  theme: v.optional(v.pipe(v.array(v.string()), v.minLength(1))),
  source: v.string(),
});
export type ModelSet = v.InferOutput<typeof ModelSet>;

const LineNumber = v.pipe(Integer, v.minValue(1));
const OmrLine = v.strictObject({ line: LineNumber, text: v.string() });

const ErratumEvidence = v.variant("kind", [
  v.strictObject({ kind: v.literal("mirror-twin"), twin: OmrLine, summary: v.string() }),
  v.strictObject({
    kind: v.literal("wall-course"),
    course: v.pipe(v.array(OmrLine), v.minLength(2)),
    summary: v.string(),
  }),
  v.strictObject({
    kind: v.literal("connector-seat"),
    misses: OmrLine,
    seat: OmrLine,
    summary: v.string(),
  }),
  v.strictObject({
    kind: v.literal("inventory-colour"),
    set: v.string(),
    inventory: v.strictObject({ id: v.string(), version: v.pipe(Integer, v.minValue(1)) }),
    part: v.string(),
    fromColor: Integer,
    toColor: Integer,
    quantity: v.pipe(Integer, v.minValue(1)),
    rows: v.pipe(v.array(v.string()), v.minLength(1)),
    summary: v.string(),
  }),
  v.strictObject({
    kind: v.literal("inventory-part"),
    set: v.string(),
    inventory: v.strictObject({ id: v.string(), version: v.pipe(Integer, v.minValue(1)) }),
    fromPart: v.string(),
    toPart: v.string(),
    color: Integer,
    relation: v.picklist([
      "revision",
      "alternate",
      "sibling-variant",
      "same-components",
      "same-category",
    ]),
    quantity: v.pipe(Integer, v.minValue(1)),
    rows: v.pipe(v.array(v.string()), v.minLength(1)),
    summary: v.string(),
  }),
]);
type ErratumEvidence = v.InferOutput<typeof ErratumEvidence>;

export const OmrErratum = v.strictObject({
  model: v.string(),
  file: v.string(),
  sha256: Sha256Hex,
  line: LineNumber,
  from: v.string(),
  to: v.string(),
  evidence: ErratumEvidence,
});
export type OmrErratum = v.InferOutput<typeof OmrErratum>;

export const OmrErrata = v.strictObject({ errata: v.array(OmrErratum) });
export type OmrErrata = v.InferOutput<typeof OmrErrata>;

export const ModelErratum = v.object({
  line: LineNumber,
  from: v.string(),
  to: v.string(),
  summary: v.string(),
});
export type ModelErratum = v.InferOutput<typeof ModelErratum>;

export const PinnedOmrErrataFile = v.strictObject({
  files: v.record(Sha256Hex, v.pipe(v.array(ModelErratum), v.minLength(1))),
  models: v.record(Sha256Hex, v.string()),
});
export type PinnedOmrErrataFile = v.InferOutput<typeof PinnedOmrErrataFile>;

const IntegerVec3 = v.tuple([Integer, Integer, Integer]);
const CountVec3 = v.tuple([Count, Count, Count]);

const BundleFarMesh = v.object({
  file: v.string(),
  voxels: Count,
  triangles: Count,
  origin: IntegerVec3,
  dims: CountVec3,
});
type BundleFarMesh = v.InferOutput<typeof BundleFarMesh>;

const FileRef = v.object({ file: v.string() });

export const BundleModelAssembly = v.strictObject({
  name: v.pipe(v.string(), v.minLength(1)),
  parts: v.pipe(Count, v.minValue(1)),
});
export type BundleModelAssembly = v.InferOutput<typeof BundleModelAssembly>;

const SetMatchLine = v.strictObject({
  part: v.string(),
  color: Integer,
  quantity: v.pipe(Integer, v.minValue(1)),
  category: v.nullable(Integer),
});

export const RealElementStandIn = v.strictObject({
  part: v.string(),
  color: Integer,
  set: v.string(),
  line: SetMatchLine,
});
export type RealElementStandIn = v.InferOutput<typeof RealElementStandIn>;

export const RealSetMatch = v.strictObject({
  set: v.string(),
  inventory: v.nullable(
    v.strictObject({ id: v.string(), version: v.pipe(Integer, v.minValue(1)) }),
  ),
  verdict: v.picklist(["exact", "buildable", "fails", "no-inventory"]),
  matched: Count,
  missing: v.array(SetMatchLine),
  surplus: v.array(v.strictObject({ ...SetMatchLine.entries, ldraw: v.nullable(v.string()) })),
  unmapped: v.array(
    v.strictObject({
      part: v.string(),
      ldrawColor: Integer,
      quantity: v.pipe(Integer, v.minValue(1)),
      reason: v.picklist(["custom", "third-party", "part", "color", "part-and-color"]),
    }),
  ),
});
export type RealSetMatch = v.InferOutput<typeof RealSetMatch>;

export const BundleModelEntry = v.object({
  name: v.string(),
  file: v.string(),
  origin: ModelOrigin,
  set: v.nullable(ModelSet),
  source: v.string(),
  authors: v.array(v.string()),
  licenses: v.array(v.string()),
  sections: v.array(ModelSection),
  inlinePartsResolvedToOfficial: v.array(InlinePartResolution),
  instances: Count,
  lattice: v.nullable(ModelLattice),
  vehicles: Count,
  trackPieces: Count,
  sha256: Sha256Hex,
  cover: BundleModelCover,
  notDrawn: v.optional(v.array(NotDrawnSection)),
  errata: v.optional(v.array(ModelErratum)),
  farMesh: v.optional(v.nullable(BundleFarMesh)),
  glyph: v.optional(FileRef),
  assemblies: v.optional(v.array(BundleModelAssembly)),
  realSet: v.optional(RealSetMatch),
});
export type BundleModelEntry = v.InferOutput<typeof BundleModelEntry>;

const CompiledMesh = v.object({
  bounds: Bounds,
  colors: v.array(Integer),
  studs: Count,
  triangles: Count,
  vertices: Count,
});

export const ManifestPart = v.object({
  ...CompiledMesh.entries,
  id: v.string(),
  path: v.string(),
  role: PartRole,
  file: v.string(),
  title: v.string(),
  ldrawCategory: v.string(),
  keywords: v.array(v.string()),
  author: v.string(),
  license: v.nullable(v.string()),
  displayColor: v.optional(DisplayColor),
  producedColors: v.optional(ProducedColors),
  glyph: v.optional(FileRef),
  thirdParty: v.optional(ThirdPartyProvenance),
  flexiblePath: v.optional(v.literal(true)),
  movedFrom: v.optional(
    v.pipe(
      v.array(v.string()),
      v.description(
        "the old numbers whose ~Moved to stubs in the pinned library end at this part, as bundle ids",
      ),
    ),
  ),
});
export type ManifestPart = v.InferOutput<typeof ManifestPart>;

const TECHNIC_STEPS_PER_LDU = 16;

const TechnicAxis = v.picklist([0, 1, 2]);
const TechnicLine = { axis: TechnicAxis, at: v.tuple([Integer, Integer]) };
const TechnicProfile = { from: Integer, radii: v.pipe(v.array(Count), v.minLength(1)) };

const TechnicHole = v.object({ ...TechnicLine, ...TechnicProfile });
type TechnicHole = v.InferOutput<typeof TechnicHole>;

const TechnicShaftComponent = v.object({
  ...TechnicProfile,
  pin: v.nullable(v.object({ origin: Integer, direction: v.picklist([-1, 1]) })),
});
type TechnicShaftComponent = v.InferOutput<typeof TechnicShaftComponent>;

const TechnicShaft = v.object({
  ...TechnicLine,
  components: v.pipe(v.array(TechnicShaftComponent), v.minLength(1)),
});
type TechnicShaft = v.InferOutput<typeof TechnicShaft>;

export const PartTechnic = v.object({
  stepsPerLdu: v.literal(TECHNIC_STEPS_PER_LDU),
  holes: v.array(TechnicHole),
  shaft: v.nullable(TechnicShaft),
});
export type PartTechnic = v.InferOutput<typeof PartTechnic>;

export const ROLLING_STEPS_PER_LDU = 16;

const RollingAxis = v.pipe(
  v.picklist([0, 1, 2]),
  v.description("the part-frame axis the band turns about: 0 is x, 1 is y, 2 is z (y up)"),
);
const RollingAt = v.pipe(
  v.tuple([Integer, Integer]),
  v.description(
    "the axis line's two coordinates perpendicular to `axis`, in ascending axis order, in sixteenths of an LDU",
  ),
);
const RollingAlong = v.pipe(
  Integer,
  v.description("a position along `axis`, in sixteenths of an LDU"),
);
const RollingStep = v.union([
  RollingAlong,
  v.pipe(
    ExactRationalText,
    v.description(
      "an exact position along `axis`, in sixteenths of an LDU, read from the printed decimals",
    ),
  ),
]);
type RollingStep = v.InferOutput<typeof RollingStep>;

const RollingRadius = v.union([
  Count,
  v.pipe(
    ExactRationalText,
    v.description("an exact radius, in sixteenths of an LDU, read from the printed decimals"),
  ),
  v.strictObject({
    root: v.pipe(
      ExactRationalText,
      v.description("the exact square of a radius, in squared sixteenths of an LDU"),
    ),
  }),
]);

function rollingStepOf(step: RollingStep): ExactRational {
  return typeof step === "number" ? exactRational(BigInt(step), 1n) : parseExactRational(step);
}

export const RollingSurface = v.pipe(
  v.object({
    source: v.literal("measured"),
    axis: RollingAxis,
    at: RollingAt,
    from: RollingStep,
    to: RollingStep,
    radii: v.pipe(
      v.tuple([RollingRadius, RollingRadius]),
      v.description(
        "the radius at `from`, then at `to`, in sixteenths of an LDU; equal for a cylinder, different for a cone",
      ),
    ),
  }),
  v.check(
    ({ from, to }) => compareExactRational(rollingStepOf(from), rollingStepOf(to)) < 0,
    "a rolling surface runs from below `to`",
  ),
  v.description(
    "an outward round band of the part's own triangles, with its ends in sixteenths: an end that identifies to the grid is published there, and a cylinder's end that doesn't is published at the nearest sixteenth inside the band, so a band never extends past its triangles; neighbours on one axis line share the end sixteenths that identify",
  ),
);
export type RollingSurface = v.InferOutput<typeof RollingSurface>;

const EndRadii = v.pipe(
  v.tuple([v.nullable(Count), v.nullable(Count)]),
  v.description("the radius at `from` and at `to` in sixteenths, null where it didn't identify"),
);

export const UnreadRaw = v.pipe(
  v.object({
    from: ExactRationalText,
    to: ExactRationalText,
    radii: v.optional(v.tuple([v.nullable(ExactRationalText), v.nullable(ExactRationalText)])),
  }),
  v.check(
    ({ from, to }) => compareExactRational(parseExactRational(from), parseExactRational(to)) <= 0,
    "a raw band runs from no higher than `to`",
  ),
  v.description(
    "the band as the reader measured it, never rounded or identified: each value the exact rational of its Float64. `from` and `to` are its ends in LDU along its axis (an unoriented band's along its own fitted line); `radii`, the radius at `from` and then at `to`, null where none was measured, appears wherever a radius was measured",
  ),
);
export type UnreadRaw = v.InferOutput<typeof UnreadRaw>;

const UnreadEnds = {
  from: v.optional(RollingAlong),
  to: v.optional(RollingAlong),
};

export const UnreadBandDiagnostic = v.pipe(
  v.variant("reason", [
    v.object({ reason: v.literal("unoriented"), raw: UnreadRaw }),
    v.object({
      reason: v.literal("centre"),
      axis: RollingAxis,
      radii: v.optional(EndRadii),
      ...UnreadEnds,
      raw: UnreadRaw,
    }),
    v.object({
      reason: v.literal("radius"),
      axis: RollingAxis,
      at: RollingAt,
      radii: EndRadii,
      ...UnreadEnds,
      raw: UnreadRaw,
    }),
    v.object({
      reason: v.literal("width"),
      axis: RollingAxis,
      at: RollingAt,
      radii: v.tuple([Count, Count]),
      ...UnreadEnds,
      raw: UnreadRaw,
    }),
    v.object({
      reason: v.picklist(["faceted", "partial", "facing", "irregular", "arcs"]),
      axis: RollingAxis,
      at: v.optional(RollingAt),
      radii: v.optional(EndRadii),
      ...UnreadEnds,
      raw: UnreadRaw,
    }),
  ]),
  v.check(
    (band) =>
      !("from" in band) || band.from === undefined || band.to === undefined || band.from <= band.to,
    "an unread band runs from no higher than `to`",
  ),
  v.description(
    "the whole row of a band the part compile found round evidence for (a ring fitting a circle with at least the coarse stud's facet count, or a revolution axis) but could not read as an outward rolling surface, as the rolling diagnostics file carries it. unoriented: round about a line that is not a part axis. centre: closed about a part axis, but no axis line identified. radius: axis line identified, a radius not. width: axis line and both radii identified, an end not (a cone; a cylinder's end is read inside the band). faceted: closed with fewer facets than the Standard-LOD stud. partial: round about the line but not a closed band. facing: outward can't be told from the winding. irregular: smooth and round about a part axis but not one complete band (oblique cuts, patches between holes), or curved about a part axis with no circle fitted. arcs: its ring fits a circle but its arcs don't go round (a band broken by prints or cut-outs). `at`, `from` and `to` appear wherever they identified; `radii` appears wherever a radius was measured, with null for an end whose radius didn't identify. `raw` carries the band as measured",
  ),
);
export type UnreadBandDiagnostic = v.InferOutput<typeof UnreadBandDiagnostic>;

const AXIAL_UNREAD_REASONS = [
  "centre",
  "radius",
  "width",
  "faceted",
  "partial",
  "facing",
  "irregular",
  "arcs",
] as const;

export const UnreadBand = v.pipe(
  v.variant("reason", [
    v.object({ reason: v.literal("unoriented") }),
    v.object({ reason: v.picklist(AXIAL_UNREAD_REASONS), axis: RollingAxis }),
  ]),
  v.description(
    "one entry per band the part compile found round evidence for but could not read as an outward rolling surface, in the order of the part's rows in the rolling diagnostics file: only the row's reason and, for every reason but unoriented, the part axis it turns about. The rest of each row, and what each reason means, is in the diagnostics file, which only inspection loads",
  ),
);
export type UnreadBand = v.InferOutput<typeof UnreadBand>;

export function servedUnreadBand(row: UnreadBandDiagnostic): UnreadBand {
  return row.reason === "unoriented"
    ? { reason: row.reason }
    : { reason: row.reason, axis: row.axis };
}

function unreadAxis(band: UnreadBand): number | null {
  return band.reason === "unoriented" ? null : band.axis;
}

export function rollingDiagnosticsFit(
  served: ReadonlyArray<UnreadBand>,
  rows: ReadonlyArray<UnreadBandDiagnostic>,
): boolean {
  return (
    served.length === rows.length &&
    served.every((band, index) => {
      const row = rows[index];
      if (row === undefined) return false;
      const expected = servedUnreadBand(row);
      return band.reason === expected.reason && unreadAxis(band) === unreadAxis(expected);
    })
  );
}

const WheelTread = v.pipe(
  v.strictObject({
    from: RollingStep,
    to: RollingStep,
    radii: v.pipe(
      v.tuple([RollingRadius, RollingRadius]),
      v.description("the radius at `from`, then at `to`, in sixteenths of an LDU"),
    ),
  }),
  v.check(
    ({ from, to }) => compareExactRational(rollingStepOf(from), rollingStepOf(to)) < 0,
    "a tread runs from below `to`",
  ),
  v.description(
    "the running surface: outboard of the flange, below its radius and above the axle's, the widest straight run of the wheel's outer bands, or the meeting runs tied for that width",
  ),
);
const WheelFlange = v.pipe(
  v.strictObject({ from: RollingStep, to: RollingStep, radius: RollingRadius }),
  v.check(
    ({ from, to }) => compareExactRational(rollingStepOf(from), rollingStepOf(to)) <= 0,
    "a flange runs from no higher than `to`",
  ),
  v.description(
    "where the wheel reaches its largest radius, inboard of the tread, in sixteenths of an LDU",
  ),
);
const RollingWheel = v.strictObject({ tread: WheelTread, flange: WheelFlange });
const RollingWheelset = v.pipe(
  v.strictObject({
    axis: RollingAxis,
    at: RollingAt,
    centreHalves: v.pipe(
      Integer,
      v.description(
        "twice the position along `axis`, in sixteenths of an LDU, of the plane the two wheels mirror each other about",
      ),
    ),
    wheels: v.pipe(
      v.tuple([RollingWheel, RollingWheel]),
      v.description("the wheel toward the low end of `axis`, then the one toward the high end"),
    ),
  }),
  v.description(
    "two flanged wheels on one axle line of the part's measured rolling surfaces, found from those surfaces alone: mirror images about one centre, each with its flange inboard of its tread and an axle or stub inboard of its flange narrower than its tread",
  ),
);
type RollingWheelset = v.InferOutput<typeof RollingWheelset>;

export const PartRolling = v.object({
  stepsPerLdu: v.literal(ROLLING_STEPS_PER_LDU),
  surfaces: v.array(RollingSurface),
  unread: v.array(UnreadBand),
  wheelsets: v.optional(v.array(RollingWheelset)),
});
export type PartRolling = v.InferOutput<typeof PartRolling>;

export const RollingDiagnosticsFile = v.strictObject({
  stepsPerLdu: v.literal(ROLLING_STEPS_PER_LDU),
  parts: v.pipe(
    v.record(v.string(), v.pipe(v.array(UnreadBandDiagnostic), v.minLength(1))),
    v.description(
      "every part with unread bands, by part id: its whole rows, in the order its served rolling lists them, so a served entry's index names its row here",
    ),
  ),
});
export type RollingDiagnosticsFile = v.InferOutput<typeof RollingDiagnosticsFile>;

export const HashedFileRef = v.strictObject({ file: v.string(), sha256: Sha256Hex });
export type HashedFileRef = v.InferOutput<typeof HashedFileRef>;

export const RollingDiagnosticsRef = HashedFileRef;
export type RollingDiagnosticsRef = HashedFileRef;

export const TOP_SURFACE_STEPS_PER_LDU = 16;

const TopSurfaceRow = v.pipe(
  v.string(),
  v.regex(/^[.fpu]+$/u),
  v.description(
    "one row of cells, in order along +x, one character per cell: f flat, p pocket, u undecided, . open",
  ),
);

export const PartTopSurface = v.pipe(
  v.object({
    stepsPerLdu: v.literal(TOP_SURFACE_STEPS_PER_LDU),
    top: v.pipe(Integer, v.description("the part's top height, in sixteenths of an LDU")),
    origin: v.pipe(
      v.tuple([Integer, Integer]),
      v.description("the cell grid's minimum x and z corner, in sixteenths of an LDU"),
    ),
    size: v.pipe(
      v.tuple([v.pipe(Integer, v.minValue(1)), v.pipe(Integer, v.minValue(1))]),
      v.description("the grid's columns along x, then its rows along z, in 20 LDU cells"),
    ),
    cells: v.pipe(v.array(TopSurfaceRow), v.description("the grid's rows, in order along +z")),
  }),
  v.check(
    ({ size: [columns, rows], cells }) =>
      cells.length === rows && cells.every((row) => row.length === columns),
    "the cell rows don't match the grid size",
  ),
  v.description(
    "what the part's top presents on each cell of its 20 LDU grid, read exactly from the LDraw decimals of its own Standard-LOD triangles. The grid covers the part's plan, which must be whole studs, and the top is the part's highest point, which must be on a sixteenth; otherwise the part has no top surface. f: every point of the cell's square lies within the 0.0005 LDU identification residual of a face lying wholly at the top height (studs standing on it don't matter). p: an upright stud centred on the cell stands below the top, every side of its group of such cells is the part's edge or an f cell, and along x or z the group's run through the cell ends in f cells at both ends. u: the cell isn't covered and a face without exact geometry may lie at the top there. .: none of these",
  ),
);
export type PartTopSurface = v.InferOutput<typeof PartTopSurface>;

export const StudRecord = v.object({ primitive: v.string(), color: Integer, matrix: Matrix });
export type StudRecord = v.InferOutput<typeof StudRecord>;

export const PartShape = v.object({
  id: v.string(),
  title: v.string(),
  role: PartRole,
  file: v.string(),
  bounds: Bounds,
  studs: v.array(StudRecord),
  displayColor: v.optional(DisplayColor),
  producedColors: v.optional(ProducedColors),
  technic: v.optional(PartTechnic),
  rolling: v.optional(PartRolling),
  topSurface: v.optional(PartTopSurface),
  outline: v.optional(PlanOutline),
  cells: v.optional(ModelFileCells),
});
export type PartShape = v.InferOutput<typeof PartShape>;

export const CatalogPart = v.object({ ...ManifestPart.entries, shape: FileRef });
export type CatalogPart = v.InferOutput<typeof CatalogPart>;

const PART_FOOTPRINT_FLOATS = 4;

const TRACK_HULL_MIN_FLOATS = 6;

export const TrackStudSurface = v.object({
  y: Finite,
  above: v.array(PlanRing),
});
export type TrackStudSurface = v.InferOutput<typeof TrackStudSurface>;

export const TrackShape = v.object({
  piece: v.string(),
  footprints: v.pipe(v.array(Finite), v.length(ZETA16_ORDER * PART_FOOTPRINT_FLOATS)),
  hull: v.pipe(
    v.array(Finite),
    v.minLength(TRACK_HULL_MIN_FLOATS, "needs at least three points"),
    v.check((hull) => hull.length % 2 === 0, "must hold x, z pairs"),
  ),
  minY: Finite,
  maxY: Finite,
  outline: PlanOutline,
  studSurface: v.optional(TrackStudSurface),
});
export type TrackShape = v.InferOutput<typeof TrackShape>;

const StudPrimitive = v.object({
  ...CompiledMesh.entries,
  name: v.string(),
  path: v.string(),
  file: v.string(),
});
type StudPrimitive = v.InferOutput<typeof StudPrimitive>;

const railHeadEntries = {
  railPart: v.string(),
  inner: ExactDecimalText,
  outer: ExactDecimalText,
  tightestCurveLdu: v.nullable(v.pipe(Finite, v.gtValue(0))),
};
export const CompilerVehicles = v.object({ railHeads: v.array(v.object(railHeadEntries)) });
export type CompilerVehicles = v.InferOutput<typeof CompilerVehicles>;
const CompilerVehicleInputs = v.strictObject({
  railHeads: v.array(v.strictObject(railHeadEntries)),
});
const TECHNIC_ROLES = ["hole", "pin", "axleEnd"] as const;

export const PrimitiveConnectorTable = v.strictObject({
  source: BundleSource,
  license: v.string(),
  primitives: v.array(
    v.strictObject({
      file: v.string(),
      title: v.string(),
      derivation: v.string(),
      snaps: v.optional(v.array(v.string())),
      whereOpen: v.optional(v.array(v.string())),
      holeEnd: v.optional(
        v.strictObject({
          counterbore: v.strictObject({ radius: Finite, length: Finite }),
          boreRadius: Finite,
        }),
      ),
      technic: v.optional(v.picklist(TECHNIC_ROLES)),
      stud: v.optional(v.literal(true)),
    }),
  ),
});
export type PrimitiveConnectorTable = v.InferOutput<typeof PrimitiveConnectorTable>;

const SECTION_SHAPE_CODES = ["R", "A", "S", "_L", "L_"] as const;

export const SectionVocabulary = v.strictObject({
  sizes: v.array(
    v.strictObject({
      gender: v.picklist(["M", "F"]),
      shape: v.picklist(SECTION_SHAPE_CODES),
      size: Finite,
    }),
  ),
  lengths: v.array(v.strictObject({ shape: v.picklist(SECTION_SHAPE_CODES), length: Finite })),
});
export type SectionVocabulary = v.InferOutput<typeof SectionVocabulary>;

export const SectionVocabularyRef = v.strictObject({ file: v.string(), sha256: Sha256Hex });
export type SectionVocabularyRef = v.InferOutput<typeof SectionVocabularyRef>;

export const LibraryBakeIndexRef = v.strictObject({ file: v.string(), sha256: Sha256Hex });
export type LibraryBakeIndexRef = v.InferOutput<typeof LibraryBakeIndexRef>;

export const LibraryConnectorsIndexRef = v.strictObject({ file: v.string(), sha256: Sha256Hex });
export type LibraryConnectorsIndexRef = v.InferOutput<typeof LibraryConnectorsIndexRef>;

export const ShadowLibraryIndexRef = v.strictObject({ file: v.string(), sha256: Sha256Hex });
export type ShadowLibraryIndexRef = v.InferOutput<typeof ShadowLibraryIndexRef>;

export const LibraryFilesRef = v.strictObject({ file: v.string(), sha256: Sha256Hex });
export type LibraryFilesRef = v.InferOutput<typeof LibraryFilesRef>;

export const LIBRARY_FILES_FORMAT = 3;

export const LibraryFilesFile = v.strictObject({
  format: v.literal(LIBRARY_FILES_FORMAT),
  source: v.strictObject(BundleSource.entries),
  files: v.string(),
  texts: v.pipe(v.record(v.string(), v.string()), v.readonly()),
});
export type LibraryFilesFile = v.InferOutput<typeof LibraryFilesFile>;

export const BundleCompiler = v.object({
  unofficialAllowlist: v.array(v.string()),
  vehicles: v.optional(CompilerVehicles),
  primitives: v.optional(PrimitiveConnectorTable),
  sectionVocabulary: SectionVocabularyRef,
  flexibleDonors: v.optional(SectionVocabularyRef),
  cavityProbe: v.string(),
  axleProbe: v.optional(v.string()),
  libraryBake: v.optional(LibraryBakeIndexRef),
  libraryConnectors: v.optional(LibraryConnectorsIndexRef),
  shadowLibrary: v.optional(ShadowLibraryIndexRef),
  libraryFiles: v.optional(LibraryFilesRef),
});
export type BundleCompiler = v.InferOutput<typeof BundleCompiler>;

export const StudioArchive = v.strictObject({
  status: v.literal("read"),
  entry: v.string(),
  ldraw: v.string(),
  studioVersion: v.nullable(v.string()),
  convertedLines: Count,
  unconvertedLines: v.array(LineNumber),
  bricklinkIds: v.record(v.string(), v.string()),
  customParts: v.array(v.string()),
  customFiles: v.array(v.strictObject({ name: v.string(), text: v.string() })),
});
export type StudioArchive = v.InferOutput<typeof StudioArchive>;

const StudioRejectionKind = v.picklist([
  "empty",
  "incomplete",
  "ldrawText",
  "notZip",
  "encrypted",
  "noModel",
]);
type StudioRejectionKind = v.InferOutput<typeof StudioRejectionKind>;

const CompilerRemedy = v.strictObject({
  ...v.omit(Remedy, ["turn", "subjects"]).entries,
  subjects: v.strictTuple([]),
});

const CompilerSubject = v.omit(Subject, ["at"]);

const CompilerReason = v.strictObject({
  ...v.omit(Reason, ["at", "detail", "remedies", "subjects"]).entries,
  subjects: v.array(CompilerSubject),
  remedies: v.exactOptional(v.pipe(v.array(CompilerRemedy), v.minLength(1, NO_REMEDIES))),
});

export const StudioRejection = v.strictObject({
  status: v.literal("rejected"),
  kind: StudioRejectionKind,
  message: v.string(),
  reason: CompilerReason,
});
export type StudioRejection = v.InferOutput<typeof StudioRejection>;

export const StudioRead = v.variant("status", [StudioArchive, StudioRejection]);
export type StudioRead = v.InferOutput<typeof StudioRead>;

const ColorChannel = v.pipe(Integer, v.minValue(0), v.maxValue(ALPHA_OPAQUE));
const ColorFraction = v.pipe(Finite, v.minValue(0), v.maxValue(1));
const GrainSize = v.pipe(Finite, v.minValue(0));

export const ColorFinish = v.picklist([
  "chrome",
  "pearlescent",
  "rubber",
  "matteMetallic",
  "metal",
]);
export type ColorFinish = v.InferOutput<typeof ColorFinish>;

const ColorGrains = {
  rgb: v.string(),
  alpha: v.optional(ColorChannel),
  luminance: v.optional(ColorChannel),
  fraction: ColorFraction,
  size: v.optional(GrainSize),
  minSize: v.optional(GrainSize),
  maxSize: v.optional(GrainSize),
};

const ColorMaterial = v.variant("kind", [
  v.object({ kind: v.literal("glitter"), ...ColorGrains, vfraction: ColorFraction }),
  v.object({ kind: v.literal("speckle"), ...ColorGrains }),
  v.object({ kind: v.literal("fabric"), fabric: v.string() }),
]);
export type ColorMaterial = v.InferOutput<typeof ColorMaterial>;

export const BundleColor = v.object({
  code: Integer,
  name: v.string(),
  rgb: v.string(),
  alpha: ColorChannel,
  edge: v.optional(v.string()),
  finish: v.optional(ColorFinish),
  luminance: v.optional(ColorChannel),
  material: v.optional(ColorMaterial),
});
export type BundleColor = v.InferOutput<typeof BundleColor>;

export const BundleCredit = v.object({
  path: v.string(),
  title: v.string(),
  author: v.string(),
  license: v.nullable(v.string()),
});
export type BundleCredit = v.InferOutput<typeof BundleCredit>;

export const BundleThumbnail = v.object({ item: v.string(), file: v.string() });
export type BundleThumbnail = v.InferOutput<typeof BundleThumbnail>;

export const BundleLod = v.picklist(["standard", "low", "far"]);
export type BundleLod = v.InferOutput<typeof BundleLod>;

export const CONNECTIVITY_LICENSE = "CC BY-SA 4.0";
export const CONNECTOR_SOURCE = COMPILER_WIRE.source;
export const CONNECTOR_STATUS = COMPILER_WIRE.status;
export const CONNECTIVITY_SOURCES: ReadonlyArray<number> = [
  CONNECTOR_SOURCE.shadow,
  CONNECTOR_SOURCE.patch,
];
const AXIS_FREE = COMPILER_WIRE.free.axis;
const MAX_PIECE = 0xffff;
const AXIS_LAST = Math.max(...Object.values(COMPILER_WIRE.axis));
const VECTOR_FLOATS = 3;

export const ConnectorPackage = v.picklist(["connectivity", "connectors"]);
export type ConnectorPackage = v.InferOutput<typeof ConnectorPackage>;

const connectorFacesEntries = {
  gender: v.array(v.picklist(Object.values(COMPILER_WIRE.gender))),
  source: v.array(v.picklist(Object.values(CONNECTOR_SOURCE))),
  status: v.array(v.picklist(Object.values(CONNECTOR_STATUS))),
  caps: v.array(Count),
  slide: v.array(v.boolean()),
  group: v.array(v.string()),
  origin: v.array(Integer),
  axis: v.array(v.pipe(Integer, v.minValue(AXIS_FREE), v.maxValue(AXIS_LAST))),
  sectionStart: v.array(Count),
  sectionCount: v.array(Count),
  sectionCode: v.array(Count),
  sectionSize: v.array(Finite),
  sectionLength: v.array(Finite),
  piece: v.array(v.pipe(Integer, v.minValue(0), v.maxValue(MAX_PIECE))),
};
const connectorFreeFacesEntries = {
  face: v.array(Count),
  origin: v.array(Finite),
  axis: v.array(Finite),
};
const ConnectorFaces = v.object(connectorFacesEntries);
const ConnectorFreeFaces = v.object(connectorFreeFacesEntries);

export const UnreadableConnector = v.picklist(["generic", "closedAtBothEnds"]);
export type UnreadableConnector = v.InferOutput<typeof UnreadableConnector>;

interface ConnectorColumns {
  readonly faces: v.InferOutput<typeof ConnectorFaces>;
  readonly free: v.InferOutput<typeof ConnectorFreeFaces>;
}

function connectorColumnsAgree({ faces, free }: ConnectorColumns): boolean {
  const count = faces.gender.length;
  const perFace = [
    faces.source,
    faces.status,
    faces.caps,
    faces.slide,
    faces.group,
    faces.axis,
    faces.sectionStart,
    faces.sectionCount,
    faces.piece,
  ];
  const sections = faces.sectionCode.length;
  return (
    perFace.every((column) => column.length === count) &&
    faces.origin.length === count * VECTOR_FLOATS &&
    faces.sectionSize.length === sections &&
    faces.sectionLength.length === sections &&
    faces.sectionStart.every((start, i) => start + (faces.sectionCount[i] ?? 0) <= sections) &&
    free.origin.length === free.face.length * VECTOR_FLOATS &&
    free.axis.length === free.face.length * VECTOR_FLOATS &&
    free.face.every((face) => face < count && faces.axis[face] === AXIS_FREE)
  );
}

const CONNECTOR_COLUMNS_DISAGREE = "connector record arrays are inconsistent";

export const ConnectorRecordFile = v.pipe(
  v.object({
    part: v.string(),
    license: v.string(),
    sectionVocabulary: v.optional(Sha256Hex),
    faces: ConnectorFaces,
    free: ConnectorFreeFaces,
    unreadable: v.array(UnreadableConnector),
  }),
  v.check((record) => connectorColumnsAgree(record), CONNECTOR_COLUMNS_DISAGREE),
);
export type ConnectorRecordFile = v.InferOutput<typeof ConnectorRecordFile>;

const CompilerConnectorRecord = v.pipe(
  v.strictObject({
    part: v.string(),
    license: v.string(),
    faces: v.strictObject(connectorFacesEntries),
    free: v.strictObject(connectorFreeFacesEntries),
    unreadable: v.array(UnreadableConnector),
  }),
  v.check((record) => connectorColumnsAgree(record), CONNECTOR_COLUMNS_DISAGREE),
);

export const ConnectorIndexFile = v.object({
  package: ConnectorPackage,
  licenses: v.array(v.string()),
  attribution: v.array(v.string()),
  sectionVocabulary: v.optional(Sha256Hex),
  source: BundleSource,
  parts: v.record(v.string(), v.nullable(FileRef)),
});
export type ConnectorIndexFile = v.InferOutput<typeof ConnectorIndexFile>;

export const ConnectorPackFile = v.object({
  package: ConnectorPackage,
  files: v.record(v.string(), v.unknown()),
});
export type ConnectorPackFile = v.InferOutput<typeof ConnectorPackFile>;

export const ConnectorPacks = v.object({ connectivity: FileRef, connectors: FileRef });
export type ConnectorPacks = v.InferOutput<typeof ConnectorPacks>;

export const TablePlane = v.object({
  depthBelowTopLdu: v.pipe(Finite, v.gtValue(0)),
});
export type TablePlane = v.InferOutput<typeof TablePlane>;

const Positive = v.pipe(Count, v.minValue(1));

const PierMatingShape = v.strictObject({
  caps: v.pipe(Integer, v.minValue(0), v.maxValue(255)),
  slide: v.boolean(),
  group: v.nullable(v.string()),
  sections: v.array(v.tuple([Integer, v.number(), v.number()])),
});

const PierScreen = v.strictObject({
  unreadable: v.boolean(),
  faces: v.array(
    v.strictObject({
      gender: Integer,
      origin: v.nullable(v.tuple([Integer, Integer, Integer])),
      direction: v.nullable(Integer),
      caps: Integer,
      slide: v.boolean(),
      group: v.nullable(v.string()),
      sections: v.array(v.tuple([Integer, v.number(), v.number()])),
    }),
  ),
});

export type PierScreen = v.InferOutput<typeof PierScreen>;

const PierMating = v.strictObject({
  studs: v.array(PierMatingShape),
  holes: v.array(PierMatingShape),
});

export const PierCourse = v.object({
  part: v.string(),
  plates: Positive,
  columns: Positive,
  rows: Positive,
  centreX: Integer,
  centreZ: Integer,
  topSixteenths: Integer,
  bottomSixteenths: Integer,
  mating: v.optional(PierMating),
  producedColors: v.array(Integer),
});
export type PierCourse = v.InferOutput<typeof PierCourse>;

function indexOf(count: number): (index: number) => boolean {
  return (index) => index >= 0 && index < count;
}

export const PierCourses = v.pipe(
  v.object({
    courses: v.array(PierCourse),
    stacks: v.array(v.tuple([Integer, Integer])),
    caps: v.array(PierCourse),
    capStacks: v.array(v.tuple([Integer, Integer])),
  }),
  v.check(
    ({ courses, stacks }) => stacks.every((pair) => pair.every(indexOf(courses.length))),
    "every stacked pair names two of the pier courses",
  ),
  v.check(
    ({ courses, caps, capStacks }) =>
      capStacks.every(
        ([lower, cap]) => indexOf(courses.length)(lower) && indexOf(caps.length)(cap),
      ),
    "every capped pair names a pier course and a cap",
  ),
);
export type PierCourses = v.InferOutput<typeof PierCourses>;

export const MeshPackRef = v.object({
  file: v.string(),
  meshes: v.pipe(v.array(v.string()), v.minLength(1)),
  atStart: v.optional(v.boolean()),
});
export type MeshPackRef = v.InferOutput<typeof MeshPackRef>;

const MeasuredPierCourse = v.strictObject({
  ...v.omit(PierCourse, ["producedColors"]).entries,
  mating: PierMating,
});
const KnownPierCourses = v.strictObject({
  courses: v.array(MeasuredPierCourse),
  caps: v.array(MeasuredPierCourse),
});
export type MeasuredPierCourse = v.InferOutput<typeof MeasuredPierCourse>;
const PierPair = v.tuple([Integer, Integer]);

export const MeasuredPierCourses = v.pipe(
  v.strictObject({
    courses: v.array(MeasuredPierCourse),
    stacks: v.array(PierPair),
    caps: v.array(MeasuredPierCourse),
    capStacks: v.array(PierPair),
    refused: v.array(v.strictObject({ part: v.string(), error: v.string() })),
  }),
  v.check(
    ({ courses, stacks }) => stacks.every((pair) => pair.every(indexOf(courses.length))),
    "every stacked pair names two of the pier courses",
  ),
  v.check(
    ({ courses, caps, capStacks }) =>
      capStacks.every(
        ([lower, cap]) => indexOf(courses.length)(lower) && indexOf(caps.length)(cap),
      ),
    "every capped pair names a pier course and a cap",
  ),
);
export type MeasuredPierCourses = v.InferOutput<typeof MeasuredPierCourses>;

export const BundleIndex = v.object({
  bundleVersion: v.pipe(v.string(), v.regex(/^[0-9a-f]{16}$/u)),
  unit: v.literal("LDU"),
  upAxis: v.literal("+Y"),
  lod: BundleLod,
  source: BundleSource,
  studPrimitives: v.array(StudPrimitive),
  colors: v.array(BundleColor),
  models: v.array(BundleModelEntry),
  catalogParts: v.array(CatalogPart),
  modified: v.string(),
  disclaimer: v.string(),
  inputs: v.object({
    ldraw: BundleSource,
    omr: BundleSource,
    lockSha256: Sha256Hex,
    paletteSha256: Sha256Hex,
  }),
  trackCatalog: TrackCatalog,
  trackBrushes: v.optional(TrackBrushes),
  trackGate: v.optional(TrackGate),
  trackShapes: v.array(TrackShape),
  tablePlane: TablePlane,
  levelCrossing: LevelCrossingFacts,
  pierCourses: PierCourses,
  compiler: v.nullable(BundleCompiler),
  connectors: FileRef,
  connectivity: FileRef,
  crosswalk: FileRef,
  connectorPacks: v.optional(ConnectorPacks),
  joiningParts: v.optional(v.array(v.string())),
  catalogPack: v.optional(FileRef),
  meshPacks: v.optional(v.array(MeshPackRef)),
  partTable: FileRef,
  creditTable: FileRef,
  thumbnails: v.array(BundleThumbnail),
  rollingDiagnostics: v.optional(RollingDiagnosticsRef),
  libraryParts: v.optional(FileRef),
  omrSets: v.optional(FileRef),
  omrErrata: v.optional(HashedFileRef),
  realSetInputs: v.optional(FileRef),
  realElementStandIns: v.optional(v.array(RealElementStandIn)),
  elementExistence: v.optional(HashedFileRef),
});
export type BundleIndex = v.InferOutput<typeof BundleIndex>;

export const PartTableFile = v.object({ parts: v.array(ManifestPart) });
export type PartTableFile = v.InferOutput<typeof PartTableFile>;

export const CreditTableFile = v.object({ credits: v.array(BundleCredit) });
export type CreditTableFile = v.InferOutput<typeof CreditTableFile>;

export const BundleManifest = v.object({
  ...BundleIndex.entries,
  ...PartTableFile.entries,
  ...CreditTableFile.entries,
});
export type BundleManifest = v.InferOutput<typeof BundleManifest>;

export const CROSSWALK_FORMAT = 1;
const MOVED_VIA = /^moved:.+$/u;
const OBSOLETE_VIA = /^obsolete:.+$/u;
const VARIANTS_VIA = /^variants:.+$/u;

export const RebrickableVia = v.union([
  v.picklist(["rebrickable-api", "ldraw-keyword", "bricklink-keyword"]),
  v.pipe(v.string(), v.regex(MOVED_VIA)),
  v.pipe(v.string(), v.regex(OBSOLETE_VIA)),
]);
export type RebrickableVia = v.InferOutput<typeof RebrickableVia>;

export const BrickLinkVia = v.union([
  v.picklist(["rebrickable-api", "ldraw-keyword"]),
  v.pipe(v.string(), v.regex(OBSOLETE_VIA)),
  v.pipe(v.string(), v.regex(VARIANTS_VIA)),
]);
export type BrickLinkVia = v.InferOutput<typeof BrickLinkVia>;

const CrosswalkComponent = v.object({ part: v.string(), color: Integer });
type CrosswalkComponent = v.InferOutput<typeof CrosswalkComponent>;

export const RejectedAssemblyIds = v.object({
  assemblies: v.array(v.string()),
  rebrickable: v.array(v.string()),
  bricklink: v.array(v.string()),
});
export type RejectedAssemblyIds = v.InferOutput<typeof RejectedAssemblyIds>;

export const CrosswalkPart = v.object({
  rebrickable: v.nullable(v.string()),
  bricklink: v.nullable(v.string()),
  via: v.object({
    rebrickable: v.nullable(RebrickableVia),
    bricklink: v.nullable(BrickLinkVia),
  }),
  rebrickableAlternatives: v.optional(v.array(v.string())),
  bricklinkAlternatives: v.optional(v.array(v.string())),
  rejectedAssemblyIds: v.optional(RejectedAssemblyIds),
  components: v.optional(v.array(CrosswalkComponent)),
  stickerSheet: v.optional(v.literal(true)),
  notSoldAlone: v.optional(v.literal(true)),
});
export type CrosswalkPart = v.InferOutput<typeof CrosswalkPart>;

export const CrosswalkColor = v.object({
  name: v.string(),
  rebrickable: v.nullable(Integer),
  bricklink: v.nullable(Integer),
  rebrickableAlternatives: v.optional(v.array(Integer)),
  bricklinkAlternatives: v.optional(v.array(Integer)),
});
export type CrosswalkColor = v.InferOutput<typeof CrosswalkColor>;

export const CrosswalkSheetColor = v.object({
  rebrickable: Integer,
  bricklink: v.nullable(Integer),
});
export type CrosswalkSheetColor = v.InferOutput<typeof CrosswalkSheetColor>;

export const CrosswalkSourcePin = v.object({
  repo: v.string(),
  commit: v.string(),
  root: v.string(),
  files: v.record(v.string(), Sha256Hex),
});
export type CrosswalkSourcePin = v.InferOutput<typeof CrosswalkSourcePin>;

export const CrosswalkFile = v.object({
  format: v.literal(CROSSWALK_FORMAT),
  sources: v.record(v.string(), CrosswalkSourcePin),
  parts: v.record(v.string(), CrosswalkPart),
  colors: v.record(IntegerString, CrosswalkColor),
  bricklinkParts: v.record(v.string(), v.array(v.string())),
  bricklinkPartVariants: v.record(v.string(), v.array(v.string())),
  bricklinkColors: v.record(IntegerString, v.array(Integer)),
  bluebrickParts: v.optional(
    v.pipe(
      v.record(v.string(), v.string()),
      v.description(
        "BlueBrick part numbers that LDraw files as something else, mapped to the bundle part BlueBrick's own part file describes; read before a BlueBrick id's number is looked up",
      ),
    ),
  ),
  stickerSheetColor: v.optional(CrosswalkSheetColor),
});
export type CrosswalkFile = v.InferOutput<typeof CrosswalkFile>;

export const LIBRARY_PARTS_FORMAT = 4;

const LibraryPartColumns = v.strictObject({
  id: v.array(v.string()),
  title: v.array(v.string()),
  otherWords: v.array(v.string()),
  category: v.array(Count),
  keywords: v.array(v.array(v.string())),
  rebrickable: v.array(v.string()),
  group: v.array(v.nullable(Count)),
  uses: v.array(Count),
  colorCount: v.array(v.pipe(Count, v.minValue(1))),
  colors: v.array(Integer),
  inventoryCount: v.array(v.pipe(Count, v.minValue(1))),
});
type LibraryPartColumns = v.InferOutput<typeof LibraryPartColumns>;

export const LibraryPartsFile = v.pipe(
  v.strictObject({
    format: v.literal(LIBRARY_PARTS_FORMAT),
    sources: v.record(v.string(), CrosswalkSourcePin),
    categories: v.array(v.string()),
    groups: v.array(v.string()),
    parts: LibraryPartColumns,
    unplaceable: v.exactOptional(v.array(v.string())),
  }),
  v.check(({ categories, groups, parts }) => {
    const count = parts.id.length;
    const perPart = [
      parts.title,
      parts.otherWords,
      parts.category,
      parts.keywords,
      parts.rebrickable,
      parts.group,
      parts.uses,
      parts.colorCount,
      parts.inventoryCount,
    ];
    const colors = parts.colorCount.reduce((sum, colorCount) => sum + colorCount, 0);
    return (
      perPart.every((column) => column.length === count) &&
      parts.colors.length === colors &&
      parts.category.every((category) => category < categories.length) &&
      parts.group.every((group) => group === null || group < groups.length)
    );
  }, "library part columns are inconsistent"),
);
export type LibraryPartsFile = v.InferOutput<typeof LibraryPartsFile>;

export const ELEMENT_EXISTENCE_FORMAT = 1;

const ElementExistenceParts = v.strictObject({
  rebrickable: v.array(v.string()),
  colorCount: v.array(Count),
  colors: v.array(Integer),
  family: v.array(v.pipe(Integer, v.minValue(NO_ELEMENT_FAMILY))),
});
type ElementExistenceParts = v.InferOutput<typeof ElementExistenceParts>;

const ElementFamilies = v.strictObject({
  colorCount: v.array(Count),
  colors: v.array(Integer),
});
type ElementFamilies = v.InferOutput<typeof ElementFamilies>;

function strictlyAscending(values: ReadonlyArray<string>): boolean {
  return values.every((value, i) => i === 0 || (values[i - 1] ?? "") < value);
}

function summed(values: ReadonlyArray<number>): number {
  return values.reduce((total, value) => total + value, 0);
}

export const ElementExistenceFile = v.pipe(
  v.strictObject({
    format: v.literal(ELEMENT_EXISTENCE_FORMAT),
    sources: v.record(v.string(), CrosswalkSourcePin),
    relaxedRelations: v.array(v.picklist(["P", "M"])),
    parts: ElementExistenceParts,
    families: ElementFamilies,
  }),
  v.check(({ parts, families }) => {
    const count = parts.rebrickable.length;
    return (
      parts.colorCount.length === count &&
      parts.family.length === count &&
      parts.colors.length === summed(parts.colorCount) &&
      families.colors.length === summed(families.colorCount) &&
      parts.family.every((family) => family < families.colorCount.length) &&
      strictlyAscending(parts.rebrickable)
    );
  }, "element existence columns are inconsistent"),
);
export type ElementExistenceFile = v.InferOutput<typeof ElementExistenceFile>;

export const OmrLibraryPin = v.strictObject({
  source: BundleSource,
  files: v.record(
    v.string(),
    v.strictObject({ sha256: Sha256Hex, bytes: v.pipe(Count, v.minValue(1)) }),
  ),
});
export type OmrLibraryPin = v.InferOutput<typeof OmrLibraryPin>;

export const OMR_SETS_FORMAT = 1;

export const ModelShape = v.pipe(v.string(), v.regex(/^[0-9a-f]{32}$/u));

export const OmrShapesFile = v.strictObject({
  authoredPoseParts: v.array(v.string()),
  models: v.record(
    v.string(),
    v.strictObject({ sha256: Sha256Hex, shape: v.nullable(ModelShape) }),
  ),
});
export type OmrShapesFile = v.InferOutput<typeof OmrShapesFile>;

export const OmrSetsFile = v.pipe(
  v.strictObject({
    format: v.literal(OMR_SETS_FORMAT),
    source: BundleSource,
    baseUrl: v.pipe(v.string(), v.url()),
    sources: v.record(v.string(), CrosswalkSourcePin),
    themes: v.array(v.pipe(v.array(v.string()), v.minLength(1))),
    sets: v.strictObject({
      number: v.array(v.string()),
      name: v.array(v.string()),
      year: v.array(Integer),
      theme: v.array(Count),
      parts: v.array(Count),
    }),
    models: v.strictObject({
      file: v.array(v.string()),
      variant: v.array(v.string()),
      sha256: v.array(Sha256Hex),
      bytes: v.array(v.pipe(Count, v.minValue(1))),
      set: v.array(Count),
      shape: v.array(v.nullable(ModelShape)),
    }),
    palette: v.strictObject({
      file: v.array(v.string()),
      variant: v.array(v.string()),
      set: v.array(v.string()),
      sha256: v.array(Sha256Hex),
      shape: v.array(v.nullable(ModelShape)),
      name: v.array(v.string()),
      year: v.array(Integer),
      theme: v.array(Count),
    }),
  }),
  v.check(({ themes, sets, models, palette }) => {
    const setCount = sets.number.length;
    const modelCount = models.file.length;
    const paletteCount = palette.file.length;
    return (
      [sets.name, sets.year, sets.theme, sets.parts].every((c) => c.length === setCount) &&
      [models.variant, models.sha256, models.bytes, models.set].every(
        (c) => c.length === modelCount,
      ) &&
      models.shape.length === modelCount &&
      [
        palette.variant,
        palette.set,
        palette.sha256,
        palette.shape,
        palette.name,
        palette.year,
        palette.theme,
      ].every((c) => c.length === paletteCount) &&
      [...sets.theme, ...palette.theme].every((theme) => theme < themes.length) &&
      models.set.every((set) => set < setCount)
    );
  }, "OMR set columns are inconsistent"),
);
export type OmrSetsFile = v.InferOutput<typeof OmrSetsFile>;

export const REAL_SET_INPUTS_FORMAT = 2;

function indicesBelow(values: ReadonlyArray<number>, count: number): boolean {
  return values.every((value) => value < count);
}

export const RealSetInputsFile = v.pipe(
  v.strictObject({
    format: v.literal(REAL_SET_INPUTS_FORMAT),
    sources: v.record(v.string(), CrosswalkSourcePin),
    compositions: Sha256Hex,
    parts: v.strictObject({
      rebrickable: v.array(v.string()),
      family: v.array(Count),
      mould: v.array(Count),
      category: v.array(v.nullable(Integer)),
      ldraw: v.array(v.nullable(v.string())),
    }),
    sets: v.strictObject({
      number: v.array(v.string()),
      inventory: v.array(v.string()),
      version: v.array(Integer),
      lines: v.array(Count),
    }),
    lines: v.strictObject({
      part: v.array(Count),
      color: v.array(Integer),
      quantity: v.array(v.pipe(Count, v.minValue(1))),
    }),
    assemblies: v.strictObject({
      part: v.array(Count),
      components: v.array(v.pipe(Count, v.minValue(1))),
    }),
    components: v.strictObject({
      part: v.array(Count),
      color: v.array(v.nullable(Integer)),
      quantity: v.array(v.pipe(Count, v.minValue(1))),
    }),
  }),
  v.check(({ parts, sets, lines, assemblies, components }) => {
    const count = parts.rebrickable.length;
    return (
      parts.family.length === count &&
      parts.mould.length === count &&
      parts.category.length === count &&
      parts.ldraw.length === count &&
      indicesBelow(parts.family, count) &&
      indicesBelow(parts.mould, count) &&
      strictlyAscending(parts.rebrickable) &&
      strictlyAscending(sets.number) &&
      sets.inventory.length === sets.number.length &&
      sets.version.length === sets.number.length &&
      sets.lines.length === sets.number.length &&
      summed(sets.lines) === lines.part.length &&
      lines.color.length === lines.part.length &&
      lines.quantity.length === lines.part.length &&
      indicesBelow(lines.part, count) &&
      assemblies.components.length === assemblies.part.length &&
      indicesBelow(assemblies.part, count) &&
      summed(assemblies.components) === components.part.length &&
      components.color.length === components.part.length &&
      components.quantity.length === components.part.length &&
      indicesBelow(components.part, count)
    );
  }, "real-set input columns are inconsistent"),
);
export type RealSetInputsFile = v.InferOutput<typeof RealSetInputsFile>;

function withVehicleInvariants<
  const TVehicle extends typeof vehicleSchema.ModelVehicle | typeof vehicleSchema.CompilerVehicle,
>(shape: TVehicle) {
  return v.pipe(
    shape,
    v.check(
      ({ ends: [front, rear] }) => rear < front,
      "a vehicle's front end must lie ahead of its rear end",
    ),
    v.check(
      ({ bogies, frontCoupler, rearCoupler }) =>
        [frontCoupler, rearCoupler].every(
          (coupler) => coupler === null || coupler.bogie === null || coupler.bogie < bogies.length,
        ),
      "a coupler names a bogie the vehicle does not have",
    ),
    v.check(
      ({ bogies, guides }) =>
        guides.every(
          (guide) =>
            (guide.bogie === null || guide.bogie < bogies.length) &&
            (!guide.articulated || guide.bogie !== null),
        ),
      "a guide names a bogie the vehicle does not have, or is articulated without one",
    ),
    v.check(
      ({ guides, frontCoupler, rearCoupler }) =>
        !(guides[0].articulated && frontCoupler !== null) &&
        !(guides[1].articulated && rearCoupler !== null),
      "an articulated end also has a coupler",
    ),
  );
}

export type { ModelCoupler, ModelGuide } from "./vehicle.generated.ts";
export const ModelVehicle = withVehicleInvariants(vehicleSchema.ModelVehicle);
export type ModelVehicle = v.InferOutput<typeof ModelVehicle>;

const ByteRange = v.pipe(v.tuple([Count, Count]), v.readonly());

const StringList = v.pipe(v.array(v.string()), v.readonly());

const ContactColorList = v.pipe(
  v.array(Integer),
  v.readonly(),
  v.description(
    "the LDraw colours the pinned LDConfig.ldr names an electric contact (Electric_Contact_*); a rail head in one of them conducts",
  ),
);

export const ShadowPatchManifest = v.looseObject({
  patches: v.array(v.looseObject({ part: v.string(), status: v.string() })),
});
export type ShadowPatchManifest = v.InferOutput<typeof ShadowPatchManifest>;

export const CompilerConnectorInputs = v.strictObject({
  primitives: v.nullable(PrimitiveConnectorTable),
  sectionVocabulary: SectionVocabulary,
  cavityProbe: v.string(),
  axleProbe: v.optional(v.string()),
  infer: StringList,
  shadowPatchManifest: v.nullable(ShadowPatchManifest),
});
export type CompilerConnectorInputs = v.InferOutput<typeof CompilerConnectorInputs>;

export const TrackGeometryQuery = v.pipe(
  v.variant("op", [
    v.strictObject({
      op: v.picklist(["ends", "rail-profiles", "gate-candidates"]),
      parts: StringList,
    }),
    v.strictObject({
      op: v.literal("catalog"),
      parts: StringList,
      contactColors: ContactColorList,
    }),
    v.strictObject({
      op: v.literal("library-survey"),
      parts: StringList,
      catalogParts: StringList,
    }),
    v.strictObject({
      op: v.literal("import-pieces"),
      parts: StringList,
      subplacements: v.optional(v.array(v.unknown())),
      catalogParts: StringList,
      catalogCarriers: v.optional(
        v.array(
          v.strictObject({
            part: v.string(),
            kind: v.string(),
            radiusStuds: v.nullable(Count),
            turnSteps: v.nullable(Count),
            straightStuds: v.nullable(Count),
            railColors: v.array(v.nullable(Integer)),
            railJoint: v.optional(v.literal(true)),
          }),
        ),
      ),
      contactColors: ContactColorList,
      rails: v.array(
        v.strictObject({
          part: v.string(),
          heads: v.array(v.tuple([v.string(), v.string()])),
        }),
      ),
      wheelsets: v.array(v.strictObject({ surfaces: v.array(RollingSurface), wheelset: Count })),
      interlock: TrackInterlock,
    }),
    v.strictObject({
      op: v.literal("pier-courses"),
      parts: v.array(
        v.strictObject({
          id: v.string(),
          reference: v.string(),
          screen: v.optional(PierScreen),
        }),
      ),
      known: v.optional(KnownPierCourses),
      studPrimitives: StringList,
      unofficialAllowlist: StringList,
      connectors: CompilerConnectorInputs,
    }),
  ]),
  v.description(
    "a question about the track geometry of library parts, answered by brick_compile::track_geometry exactly as the native track-geometry binary answers it, or by the plugin that measures the asked part facts",
  ),
);
export type TrackGeometryQuery = v.InferOutput<typeof TrackGeometryQuery>;

export const SHADOW_NAMESPACE = COMPILER_WIRE.namespace.shadow;
export const SHADOW_PATCH_NAMESPACE = COMPILER_WIRE.namespace.shadowPatch;

export const InferredConnectorRecords = v.strictObject({
  connectivity: v.nullable(CompilerConnectorRecord),
  connectors: v.nullable(CompilerConnectorRecord),
});
export type InferredConnectorRecords = v.InferOutput<typeof InferredConnectorRecords>;

export const BakeShard = v.pipe(
  v.strictObject({ from: Count, to: Count, of: Count, visibilityOnly: v.boolean() }),
  v.check(
    (shard) => shard.from <= shard.to && shard.to <= shard.of && shard.of > 0,
    "a bake shard is a slice of the candidates",
  ),
  v.readonly(),
);
export type BakeShard = v.InferOutput<typeof BakeShard>;

const AUTHORED_LINE_KINDS = ["instance", "placement"] as const;
const AUTHORED_GRIDS = ["whole", "half", "quarter", "eighth", "sixteenth", "unidentified"] as const;
const AUTHORED_AXES = [0, 1, 2] as const;
const AuthoredLineKind = v.picklist(AUTHORED_LINE_KINDS);

const authoredLinesEntries = { line: v.array(Count), lineKind: v.array(AuthoredLineKind) };
const AUTHORED_LINES_DISAGREE = "authored line columns must have equal lengths";

interface AuthoredLineColumns {
  readonly line: ReadonlyArray<number>;
  readonly lineKind: ReadonlyArray<string>;
}

function authoredLinesAgree({ line, lineKind }: AuthoredLineColumns): boolean {
  return line.length === lineKind.length;
}

export const AuthoredLines = v.pipe(
  v.object(authoredLinesEntries),
  v.check((lines) => authoredLinesAgree(lines), AUTHORED_LINES_DISAGREE),
);
export type AuthoredLines = v.InferOutput<typeof AuthoredLines>;
const CompilerAuthoredLines = v.pipe(
  v.strictObject(authoredLinesEntries),
  v.check((lines) => authoredLinesAgree(lines), AUTHORED_LINES_DISAGREE),
);

const carriedPartsEntries = { part: v.array(Count), via: v.array(Count), onto: v.array(Count) };
const CARRIED_PARTS_DISAGREE = "carried part columns must have equal lengths";

interface CarriedPartColumns {
  readonly part: ReadonlyArray<number>;
  readonly via: ReadonlyArray<number>;
  readonly onto: ReadonlyArray<number>;
}

function carriedPartsAgree({ part, via, onto }: CarriedPartColumns): boolean {
  return via.length === part.length && onto.length === part.length;
}

const CARRIED_PARTS_DESCRIPTION =
  "parts the OMR authoring identification carries onto an authored partner: each row is a part, translated with the rest of its group so that the group's via part keeps its authored offset from onto, a part of the group it joins where the file puts them; groups follow each other in the order they are carried";
const CarriedParts = v.pipe(
  v.object(carriedPartsEntries),
  v.check((carried) => carriedPartsAgree(carried), CARRIED_PARTS_DISAGREE),
  v.description(CARRIED_PARTS_DESCRIPTION),
);
const CompilerCarriedParts = v.pipe(
  v.strictObject(carriedPartsEntries),
  v.check((carried) => carriedPartsAgree(carried), CARRIED_PARTS_DISAGREE),
  v.description(CARRIED_PARTS_DESCRIPTION),
);

const KEPT_AUTHORED_DISAGREE = "kept authored columns must have equal lengths";
export const KeptAuthored = v.pipe(
  v.strictObject({
    ...authoredLinesEntries,
    axis: v.array(v.picklist(AUTHORED_AXES)),
    carried: CompilerCarriedParts,
  }),
  v.check(
    (kept) => kept.line.length === kept.lineKind.length && kept.line.length === kept.axis.length,
    KEPT_AUTHORED_DISAGREE,
  ),
  v.description(
    "what the OMR authoring identification does to keep the joints the file makes: the coordinates it keeps as authored (exact prints whose move would break a joint that holds where the file puts its parts or under the dust-only identification, and the moves of a part that would leave a partner that does not move, where holding them breaks no joint the dust-only identification makes), each line by kind and index as in authoredIdentification and its axis, 0 for x, 1 for y and 2 for z in the line's parent frame; and the parts it carries onto an authored partner (carried)",
  ),
);
export type KeptAuthored = v.InferOutput<typeof KeptAuthored>;

function authoredRowsEntries<TRational extends v.GenericSchema>(rational: TRational) {
  return {
    line: v.array(Count),
    lineKind: v.array(AuthoredLineKind),
    axis: v.array(v.picklist(AUTHORED_AXES)),
    printed: v.array(v.string()),
    grid: v.array(v.picklist(AUTHORED_GRIDS)),
    identified: v.array(v.nullable(rational)),
    residual: v.array(v.nullable(rational)),
  };
}
const AUTHORED_ROWS_DISAGREE = "authored row columns must have equal lengths";
const AUTHORED_ROWS_UNPAIRED =
  "an authored row has an identified value and residual exactly when its grid isn't unidentified";

interface AuthoredRowColumns {
  readonly line: ReadonlyArray<number>;
  readonly lineKind: ReadonlyArray<string>;
  readonly axis: ReadonlyArray<number>;
  readonly printed: ReadonlyArray<string>;
  readonly grid: ReadonlyArray<string>;
  readonly identified: ReadonlyArray<unknown>;
  readonly residual: ReadonlyArray<unknown>;
}

function authoredRowsAgree(rows: AuthoredRowColumns): boolean {
  return [rows.lineKind, rows.axis, rows.printed, rows.grid, rows.identified, rows.residual].every(
    (column) => column.length === rows.line.length,
  );
}

function authoredRowsPaired({ grid, identified, residual }: AuthoredRowColumns): boolean {
  return grid.every(
    (name, row) =>
      (name === "unidentified") === (identified[row] === null) &&
      (identified[row] === null) === (residual[row] === null),
  );
}

const AuthoredRows = v.pipe(
  v.object(authoredRowsEntries(ExactRationalText)),
  v.check((rows) => authoredRowsAgree(rows), AUTHORED_ROWS_DISAGREE),
  v.check((rows) => authoredRowsPaired(rows), AUTHORED_ROWS_UNPAIRED),
);
type AuthoredRows = v.InferOutput<typeof AuthoredRows>;
const CompilerAuthoredRows = v.pipe(
  v.strictObject(authoredRowsEntries(CompilerExactRational)),
  v.check((rows) => authoredRowsAgree(rows), AUTHORED_ROWS_DISAGREE),
  v.check((rows) => authoredRowsPaired(rows), AUTHORED_ROWS_UNPAIRED),
);

const AuthoredRuleVersion = v.pipe(Integer, v.minValue(1));

export const AuthoredIdentification = v.object({
  ruleVersion: AuthoredRuleVersion,
  rows: AuthoredRows,
  excludedRotated: AuthoredLines,
  carried: v.optional(CarriedParts),
});
export type AuthoredIdentification = v.InferOutput<typeof AuthoredIdentification>;
const CompilerAuthoredIdentification = v.strictObject({
  ruleVersion: AuthoredRuleVersion,
  rows: CompilerAuthoredRows,
  excludedRotated: CompilerAuthoredLines,
  excludedTrack: CompilerAuthoredLines,
  carried: CompilerCarriedParts,
});

function carriedPartsFit(carried: CarriedPartColumns | undefined, instanceCount: number): boolean {
  return (
    carried === undefined ||
    [carried.part, carried.via, carried.onto].every((column) =>
      column.every((instance) => instance < instanceCount),
    )
  );
}

export const RecordedIdentification = v.pipe(
  v.strictObject({
    model: v.string(),
    line: v.pipe(v.array(Count), v.readonly()),
    lineKind: v.pipe(v.array(AuthoredLineKind), v.readonly()),
    axis: v.pipe(v.array(v.picklist(AUTHORED_AXES)), v.readonly()),
    printed: v.pipe(v.array(v.string()), v.readonly()),
    identified: v.pipe(v.array(v.nullable(ExactRationalText)), v.readonly()),
    carried: CompilerCarriedParts,
    undrawnSections: v.pipe(v.array(v.string()), v.readonly()),
  }),
  v.check(
    (rows) =>
      [rows.lineKind, rows.axis, rows.printed, rows.identified].every(
        (column) => column.length === rows.line.length,
      ),
    "recorded identification columns must have equal lengths",
  ),
  v.description(
    "a model's recorded identification rows, as the pipeline published them in its bundle model file, named by the model, for the compiler to move each authored line by its recorded value instead of identifying it, then carry the recorded carried parts (carried) as the pipeline did: it refuses, naming the model, a row whose line, kind and axis it doesn't reach with exactly the printed value. An instance row's line, and each carried part, via and onto, counts only the instances the model draws, as the pipeline published it, so the walk leaves out every instance of an undrawn section",
  ),
);
export type RecordedIdentification = v.InferOutput<typeof RecordedIdentification>;

export function recordedIdentification(
  model: string,
  { rows, carried }: AuthoredIdentification,
  notDrawn: ReadonlyArray<NotDrawnSection>,
): RecordedIdentification {
  return {
    model,
    line: rows.line,
    lineKind: rows.lineKind,
    axis: rows.axis,
    printed: rows.printed,
    identified: rows.identified,
    carried: carried ?? { part: [], via: [], onto: [] },
    undrawnSections: notDrawn.map(({ section }) => section),
  };
}

export function authoredLinesFit(
  lines: AuthoredLines,
  instanceCount: number,
  placementCount: number,
): boolean {
  return lines.line.every((line, row) =>
    lines.lineKind[row] === "instance" ? line < instanceCount : line < placementCount,
  );
}

export const CompilerColor = v.strictObject({
  code: Count,
  rgb: v.pipe(v.string(), v.regex(/^#[0-9A-F]{6}$/iu)),
  alpha: v.pipe(Integer, v.minValue(0), v.maxValue(ALPHA_OPAQUE)),
});
export type CompilerColor = v.InferOutput<typeof CompilerColor>;

export const CompilerColors = v.pipe(v.array(CompilerColor), v.readonly());

export const CompilerGlyphInputs = v.strictObject({
  colors: CompilerColors,
});
export type CompilerGlyphInputs = v.InferOutput<typeof CompilerGlyphInputs>;

const RidesHeadBand = v.strictObject({ inner: ExactRationalText, outer: ExactRationalText });
export const RidesHead = v.pipe(
  v.strictObject({ bands: v.pipe(v.array(RidesHeadBand), v.minLength(1), v.readonly()) }),
  v.description(
    "one rail head beside the track centre: its +side bands as (inner, outer) distances from the centre in LDU, mirrored about a wheelset's centre for the other side",
  ),
);
export type RidesHead = v.InferOutput<typeof RidesHead>;

export const OffGridInstance = v.strictObject({
  instance: Count,
  at: v.pipe(v.tuple([Integer, Integer, Integer]), v.readonly()),
  heading: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(15)),
});
export type OffGridInstance = v.InferOutput<typeof OffGridInstance>;

const FrameOffset = v.pipe(Vec3, v.readonly());
const OriginFrame = v.strictObject({
  offset: v.pipe(
    FrameOffset,
    v.description(
      "the x, y and z offset in LDU of the one line a model framed by its origin places, as the compiler read it; zero when the framed file places more than one line",
    ),
  ),
  wrapper: v.exactOptional(v.literal(true)),
});
const OffGrid = v.pipe(v.tuple([Finite, Finite]), v.readonly());

const LayoutFrame = v.strictObject({
  parts: v.pipe(v.number(), v.integer(), v.minValue(0)),
  shift: FrameOffset,
});

export const LayoutFramePiece = v.strictObject({
  name: v.string(),
  text: v.string(),
  moved: FrameOffset,
  plain: v.nullable(LayoutFrame),
  plainOffLattice: v.boolean(),
  framed: v.nullable(v.strictObject({ frame: LayoutFrame, offset: FrameOffset })),
});
export type LayoutFramePiece = v.InferOutput<typeof LayoutFramePiece>;

const LayoutFramePose = v.pipe(
  v.tuple([
    v.pipe(v.number(), v.integer()),
    v.pipe(v.number(), v.integer()),
    v.pipe(v.number(), v.integer()),
  ]),
  v.readonly(),
);
export const LayoutFrameMember = v.variant("kind", [
  v.strictObject({ kind: v.literal("plain"), pose: LayoutFramePose, offGrid: OffGrid }),
  v.strictObject({
    kind: v.literal("frame"),
    offset: FrameOffset,
    text: v.string(),
    pose: v.nullable(LayoutFramePose),
    offGrid: OffGrid,
  }),
  v.strictObject({ kind: v.literal("out") }),
]);
export type LayoutFrameMember = v.InferOutput<typeof LayoutFrameMember>;

export const CompilerLayoutFrames = v.strictObject({
  status: v.literal("framed"),
  layout: v.strictObject({
    anchor: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
    members: v.pipe(v.array(LayoutFrameMember), v.readonly()),
    originFrames: v.pipe(v.array(v.nullable(OriginFrame)), v.readonly()),
  }),
});
export type CompilerLayoutFrames = v.InferOutput<typeof CompilerLayoutFrames>;

export const CompilerLayoutParts = v.strictObject({
  status: v.literal("split"),
  texts: v.pipe(v.array(v.string()), v.readonly()),
  parts: v.pipe(
    v.array(
      v.strictObject({
        name: v.string(),
        text: Count,
        line: v.nullable(v.string()),
        moved: FrameOffset,
      }),
    ),
    v.readonly(),
  ),
});
export type CompilerLayoutParts = v.InferOutput<typeof CompilerLayoutParts>;

const LduVec3 = v.pipe(v.tuple([Finite, Finite, Finite]), v.readonly());

const FreeConnectorInput = v.strictObject({
  part: Count,
  male: v.boolean(),
  origin: LduVec3,
  axis: LduVec3,
  caps: Count,
  slide: v.boolean(),
  group: v.exactOptional(v.string()),
  sections: v.array(v.strictObject({ code: Count, size: Finite, length: Finite })),
});

export const ChosenFileText = v.strictObject({
  name: v.string(),
  text: v.string(),
  part: v.boolean(),
});
export type ChosenFileText = v.InferOutput<typeof ChosenFileText>;

export const PartFilesAssembled = v.strictObject({
  status: v.literal("assembled"),
  files: v.array(v.strictObject({ from: Count, text: v.nullable(v.string()) })),
});
export type AssembledFileText = v.InferOutput<typeof PartFilesAssembled>["files"][number];

export const CompilerRequest = v.variant("op", [
  v.strictObject({
    op: v.literal("readModel"),
    omrAuthoringIdentification: v.exactOptional(v.boolean()),
    authoredPoseParts: v.exactOptional(StringList),
    keptAuthored: v.exactOptional(KeptAuthored),
    recordedIdentification: v.exactOptional(RecordedIdentification),
  }),
  v.strictObject({ op: v.literal("readStudio") }),
  v.strictObject({ op: v.literal("assemblePartFiles"), files: v.array(ChosenFileText) }),
  v.strictObject({ op: v.literal("readBlueBrick") }),
  v.strictObject({ op: v.literal("writeLayout") }),
  v.strictObject({ op: v.literal("layoutParts"), fileName: v.string() }),
  v.strictObject({ op: v.literal("relayBlueBrick"), query: BlueBrickRelayQuery }),
  v.strictObject({
    op: v.literal("layoutFrames"),
    pieces: v.pipe(v.array(LayoutFramePiece), v.readonly()),
  }),
  v.strictObject({
    op: v.literal("compile"),
    lod: BundleLod,
    studPrimitives: StringList,
    unofficialAllowlist: StringList,
    connectors: CompilerConnectorInputs,
    parts: StringList,
    inlineChecks: v.pipe(
      v.array(v.strictObject({ inline: v.string(), official: v.string() })),
      v.readonly(),
    ),
    records: v.exactOptional(v.boolean()),
    glyphs: v.exactOptional(CompilerGlyphInputs),
  }),
  v.strictObject({
    op: v.literal("bakeNeeds"),
    studPrimitives: StringList,
    vehicles: v.exactOptional(v.nullable(CompilerVehicleInputs)),
  }),
  v.strictObject({
    op: v.literal("wheelsetRides"),
    surfaces: v.pipe(v.array(RollingSurface), v.readonly()),
    heads: v.pipe(v.array(RidesHead), v.readonly()),
  }),
  v.strictObject({ op: v.literal("trackGeometry"), query: TrackGeometryQuery }),
  v.strictObject({
    op: v.literal("bake"),
    studPrimitives: StringList,
    unofficialAllowlist: StringList,
    colors: CompilerColors,
    tableDepthLdu: v.pipe(Finite, v.gtValue(0)),
    vehicles: v.nullable(CompilerVehicleInputs),
    shard: v.exactOptional(BakeShard),
    keepParts: v.exactOptional(v.boolean()),
    omrAuthoringIdentification: v.exactOptional(v.boolean()),
    authoredPoseParts: v.exactOptional(StringList),
    keptAuthored: v.exactOptional(KeptAuthored),
    recordedIdentification: v.exactOptional(RecordedIdentification),
    glyph: v.exactOptional(v.boolean()),
    seatOffset: v.pipe(
      v.exactOptional(v.pipe(v.tuple([Finite, Finite]), v.readonly())),
      v.description(
        "for a visibility-only shard: the seat offset the placement shard found, so this shard moves the model into the same frame before it draws the glyph",
      ),
    ),
    freeConnectors: v.exactOptional(v.array(FreeConnectorInput)),
  }),
]);
export type CompilerRequest = v.InferOutput<typeof CompilerRequest>;

export const CompilerLibraryDelta = v.strictObject({
  key: v.string(),
  files: v.pipe(v.array(v.strictObject({ path: v.string(), bytes: ByteRange })), v.readonly()),
  absent: StringList,
});
export type CompilerLibraryDelta = v.InferOutput<typeof CompilerLibraryDelta>;

export const CompilerRecordDelta = v.strictObject({
  key: v.string(),
  files: v.pipe(v.array(v.strictObject({ reference: v.string(), bytes: ByteRange })), v.readonly()),
  references: StringList,
});
export type CompilerRecordDelta = v.InferOutput<typeof CompilerRecordDelta>;

export const COMPILER_PROTOCOL = COMPILER_WIRE.protocol.version;

export const CompilerFlexibleDonors = v.strictObject({
  donors: v.array(
    v.strictObject({
      donor: v.string(),
      pieces: v.array(
        v.strictObject({
          part: v.string(),
          placement: v.pipe(v.array(Finite), v.length(MATRIX_FLOATS)),
          inverted: v.boolean(),
        }),
      ),
      donorY: v.pipe(v.array(Finite), v.length(2)),
      provenance: v.string(),
      status: v.picklist(["unverified", "verified"]),
    }),
  ),
  fallbackPrimitives: v.array(v.string()),
  privateDonorPrefixes: v.array(v.string()),
});
export type CompilerFlexibleDonors = v.InferOutput<typeof CompilerFlexibleDonors>;

export const CompilerEnvelope = v.strictObject({
  request: CompilerRequest,
  segments: v.record(v.string(), ByteRange),
  library: v.exactOptional(CompilerLibraryDelta),
  records: v.exactOptional(CompilerRecordDelta),
  flexibleDonors: v.exactOptional(CompilerFlexibleDonors),
});
export type CompilerEnvelope = v.InferOutput<typeof CompilerEnvelope>;

export const CompilerBlobs = v.record(v.string(), ByteRange);
export type CompilerBlobs = v.InferOutput<typeof CompilerBlobs>;

const HexRgb = v.pipe(v.string(), v.regex(/^#[0-9A-F]{6}$/u));

const FileColorMaterial = v.variant("kind", [
  v.strictObject({ kind: v.literal("glitter"), ...ColorGrains, vfraction: ColorFraction }),
  v.strictObject({ kind: v.literal("speckle"), ...ColorGrains }),
  v.strictObject({ kind: v.literal("fabric"), fabric: v.string() }),
]);

export const FileColor = v.pipe(
  v.strictObject({
    section: v.string(),
    name: v.string(),
    code: Count,
    value: HexRgb,
    alpha: v.pipe(Count, v.maxValue(255)),
    edge: v.nullable(HexRgb),
    drawnAs: Count,
    instances: Count,
    finish: v.optional(ColorFinish),
    luminance: v.optional(ColorChannel),
    material: v.optional(FileColorMaterial),
    unreadMaterial: v.optional(v.string()),
  }),
  v.description(
    "a `0 !COLOUR` definition the model file itself makes, in `section` (its FILE), with the part instances it colours and the code they're drawn under (`drawnAs`). An opaque one with none of CHROME, PEARLESCENT, RUBBER, MATTE_METALLIC, METAL, LUMINANCE or a read MATERIAL is drawn as the direct colour of its VALUE. Any other is drawn under a code of the model's own, never under its own code, which LDConfig may define as another colour: a translucent one in the translucent file colour range, an opaque one in the finished file colour range. Its VALUE, ALPHA, `edge` (the file's EDGE when it's given as #RRGGBB, else null), `finish`, `luminance` and `material` say how, read as LDConfig's own colours are. That code means this colour only within this model. `unreadMaterial` is the text after MATERIAL when it isn't a material LDraw defines (GLITTER or SPECKLE with a VALUE and FRACTION, GLITTER with a VFRACTION too, or FABRIC) with every value in range; the colour is then drawn without it",
  ),
);
export type FileColor = v.InferOutput<typeof FileColor>;

export const CompilerModelRead = v.strictObject({
  status: v.literal("read"),
  sections: v.array(CompilerSection),
  submodelNames: v.array(v.string()),
  parts: v.array(v.string()),
  inlineParts: v.array(v.strictObject({ inline: v.string(), official: v.string() })),
  looseGeometry: v.array(
    v.strictObject({ section: v.string(), triangles: Count, quads: Count, occurrences: Count }),
  ),
  damagedLines: v.array(LineNumber),
  fileColors: v.optional(v.array(FileColor), []),
  instances: Count,
  shape: v.nullable(ModelShape),
  lsynth: v.array(
    v.strictObject({
      label: v.string(),
      color: Count,
      unverified: v.optional(v.boolean()),
      provenance: v.optional(v.array(v.string())),
    }),
  ),
  authoredIdentification: v.optional(CompilerAuthoredIdentification),
  blobs: CompilerBlobs,
});
export type CompilerModelRead = v.InferOutput<typeof CompilerModelRead>;

const CompilerNeed = v.strictObject({ status: v.literal("need"), paths: v.array(v.string()) });

export const MalformedFinding = v.pipe(
  v.strictObject({
    file: v.string(),
    kind: v.picklist(["nonFinite", "unparsed", "unresolvable"]),
  }),
  v.description(
    "one finding that made the compile refuse a part before building any mesh. nonFinite: a number that is NaN or infinite. unparsed: a type 1 to 4 line that does not parse. unresolvable: a position, in the part's frame, too far out to resolve the 0.0005 LDU identification. `file` is a path: for unparsed, the file holding the line; for nonFinite, the file whose own line holds the value, or the part when only a composed position is non-finite; for unresolvable, the part",
  ),
);
export type MalformedFinding = v.InferOutput<typeof MalformedFinding>;

const CompilerFailure = v.strictObject({
  status: v.literal("failed"),
  kind: v.picklist(["unresolved", "tooDeep", "unofficial", "noStudRing", "malformed", "tooLarge"]),
  message: v.string(),
  missing: v.exactOptional(v.string()),
  from: v.exactOptional(v.string()),
  path: v.exactOptional(v.string()),
  ldrawOrg: v.exactOptional(v.string()),
  findings: v.exactOptional(v.array(MalformedFinding)),
  cause: v.exactOptional(v.picklist(["beyondAddressSpace", "memoryUnavailable"])),
});

const CompilerInlineFailure = v.strictObject({
  status: CompilerFailure.entries.status,
  kind: v.picklist(["unresolved", "tooDeep", "malformed"]),
  message: CompilerFailure.entries.message,
  missing: CompilerFailure.entries.missing,
  from: CompilerFailure.entries.from,
  findings: CompilerFailure.entries.findings,
});

const Reference = { reference: v.string() };
const InlinePair = { inline: v.string(), official: v.string() };

export const CompilerCompile = v.strictObject({
  status: v.literal("compiled"),
  parts: v.array(
    v.variant("status", [
      v.strictObject({
        status: v.literal("compiled"),
        ...Reference,
        glb: ByteRange,
        record: v.nullable(ByteRange),
        glyph: v.nullable(ByteRange),
        glyphIssue: v.exactOptional(v.string()),
        file: v.string(),
        header: CompilerSection,
        files: Count,
        connectors: v.nullable(InferredConnectorRecords),
      }),
      v.strictObject({ ...CompilerNeed.entries, ...Reference }),
      v.strictObject({ ...CompilerFailure.entries, ...Reference }),
    ]),
  ),
  inline: v.array(
    v.variant("status", [
      v.strictObject({
        status: v.literal("measured"),
        ...InlinePair,
        maxMeasuredDistanceLdu: Finite,
        surfaceWithinWeld: v.boolean(),
        inlineColors: v.array(Count),
        officialColors: v.array(Count),
        colorsMatch: v.boolean(),
        withinWeld: v.boolean(),
      }),
      v.strictObject({ ...CompilerNeed.entries, ...InlinePair }),
      v.strictObject({ ...CompilerInlineFailure.entries, ...InlinePair }),
    ]),
  ),
  weldEpsilonLdu: Finite,
});
export type CompilerCompile = v.InferOutput<typeof CompilerCompile>;

export const CompilerVehicle = withVehicleInvariants(vehicleSchema.CompilerVehicle);
export type CompilerVehicle = v.InferOutput<typeof CompilerVehicle>;

const Duration = v.pipe(Finite, v.minValue(0));

export const CompilerBakePhases = v.strictObject({
  decodeMs: Duration,
  compileMs: Duration,
  latticeMs: Duration,
  coverMs: Duration,
  vehiclesMs: Duration,
});
export type CompilerBakePhases = v.InferOutput<typeof CompilerBakePhases>;

const SeatIntrusion = v.strictObject({
  at: v.tuple([Finite, Finite]),
  depth: Finite,
  instance: Count,
});

export const SeatRefusal = v.strictObject({
  phase: v.tuple([StudPhase, StudPhase]),
  floorY: Finite,
  intrusions: v.array(SeatIntrusion),
});
export type SeatRefusal = v.InferOutput<typeof SeatRefusal>;

export const CompilerBaked = v.strictObject({
  status: v.literal("baked"),
  instances: Count,
  recordedParts: Count,
  resumedParts: Count,
  lattice: v.nullable(CompilerLattice),
  originFrame: v.exactOptional(OriginFrame),
  latticeIssue: v.exactOptional(v.string()),
  latticeReason: v.exactOptional(CompilerReason),
  seatRefusals: v.exactOptional(v.array(SeatRefusal)),
  offGridInstances: v.exactOptional(v.array(OffGridInstance)),
  unseatable: v.exactOptional(
    v.strictObject({
      sites: v.array(
        v.strictObject({
          male: v.boolean(),
          origin: SiteVec3,
          axis: SiteVec3,
          caps: Count,
          slide: v.boolean(),
          group: v.exactOptional(v.string()),
          sections: v.array(v.strictObject({ code: Count, size: Finite, length: Finite })),
        }),
      ),
    }),
  ),
  cover: v.strictObject({
    studs: Count,
    coveredStuds: Count,
    keptOpenBelow: Count,
    cells: v.nullable(
      v.strictObject({
        origin: v.tuple([Finite, Finite]),
        size: CellGridSize,
        bottomY: Finite,
        fieldStuds: FieldStuds,
      }),
    ),
  }),
  vehicles: v.exactOptional(v.array(CompilerVehicle)),
  vehicleIssue: v.exactOptional(v.string()),
  savedVehicles: v.exactOptional(v.array(CompilerVehicle)),
  savedVehicleIssue: v.exactOptional(v.string()),
  glyph: v.exactOptional(ByteRange),
  glyphIssue: v.exactOptional(v.string()),
  keptAuthored: v.exactOptional(KeptAuthored),
  phases: CompilerBakePhases,
  blobs: CompilerBlobs,
});
export type CompilerBaked = v.InferOutput<typeof CompilerBaked>;

export const CompilerBakeNeeds = v.variant("status", [
  v.strictObject({ status: v.literal("complete") }),
  v.strictObject({
    ...CompilerNeed.entries,
    optional: v.exactOptional(v.array(v.string())),
  }),
]);
export type CompilerBakeNeeds = v.InferOutput<typeof CompilerBakeNeeds>;

export const CompilerBake = v.variant("status", [
  CompilerBaked,
  CompilerNeed,
  v.strictObject({ status: v.literal("failed"), message: v.string() }),
]);
export type CompilerBake = v.InferOutput<typeof CompilerBake>;

export const CompilerError = v.strictObject({
  status: v.literal("error"),
  message: v.string(),
  reason: v.exactOptional(CompilerReason),
});

export const CompilerTrackGeometry = v.variant("status", [
  v.strictObject({
    status: v.literal("geometry"),
    result: v.pipe(
      v.unknown(),
      v.description("the JSON the native track-geometry binary prints for the same query"),
    ),
  }),
  CompilerNeed,
]);
export type CompilerTrackGeometry = v.InferOutput<typeof CompilerTrackGeometry>;

const ImportedTrackPiece = v.strictObject({
  title: v.string(),
  kind: PieceKind,
  status: v.literal("unverified"),
  connectors: v.array(
    v.strictObject({
      coefficients: v.array(v.string()),
      heading: Integer,
      status: v.literal("unverified"),
      residualLdu: Finite,
      railPart: v.nullable(v.string()),
      railColor: v.nullable(Integer),
      railColorReason: v.optional(RailColorReason),
      endFace: v.optional(
        v.strictObject({
          from: CompilerExactRational,
          to: CompilerExactRational,
          status: v.literal("unverified"),
        }),
      ),
    }),
  ),
  routes: v.array(
    v.strictObject({
      from: Count,
      to: Count,
      lengthLdu: Finite,
      segments: v.array(
        v.variant("kind", [
          v.strictObject(straightSegmentEntries),
          v.strictObject(arcSegmentEntries),
        ]),
      ),
    }),
  ),
  size: v.strictObject(trackPieceSizeEntries),
  partFrame: v.strictObject(TrackPartFrame.entries),
  railTopY: ExactDecimalText,
  outline: v.optional(PlanOutline),
});
type ImportedTrackPiece = v.InferOutput<typeof ImportedTrackPiece>;

export const ImportedTrackPart = v.pipe(
  v.strictObject({
    part: v.string(),
    unreadable: v.optional(v.string()),
    faceEnds: v.optional(Count),
    measuredEnds: v.optional(
      v.pipe(
        Count,
        v.description(
          "end faces measured from the part's own mesh as a curve's, by the pipeline's measured-curve path, when the face rule finds none",
        ),
      ),
    ),
    gate: v.optional(
      v.array(v.strictObject({ riders: v.array(Count), reason: v.nullable(v.string()) })),
    ),
    refusal: v.optional(v.string()),
    looseRail: v.optional(v.literal(true)),
    piece: v.optional(ImportedTrackPiece),
    system: v.optional(
      v.union([
        v.strictObject({ catalog: v.string() }),
        v.strictObject({ own: v.nullable(v.string()) }),
      ]),
    ),
    placed: v.optional(
      v.array(
        v.strictObject({
          part: v.string(),
          matrix: v.pipe(v.array(v.string()), v.length(12)),
          rails: v.optional(v.tuple([Count, Count])),
        }),
      ),
    ),
  }),
  v.description(
    "what the import found in one part: its face ends, which pool wheelsets ride each, the piece the builder made or why it refused, its system, and the catalog track pieces its own file places, with their y-up matrices in the part's frame",
  ),
);
export type ImportedTrackPart = v.InferOutput<typeof ImportedTrackPart>;

export const ImportedTrackParts = v.array(ImportedTrackPart);

export const CompilerLayoutWritten = v.strictObject({
  status: v.literal("written"),
  text: v.string(),
});
export type CompilerLayoutWritten = v.InferOutput<typeof CompilerLayoutWritten>;

export const CompilerWheelsetRides = v.strictObject({
  status: v.literal("rides"),
  wheelsets: v.array(
    v.strictObject({
      wheelset: RollingWheelset,
      contacts: v.pipe(
        v.array(
          v.nullable(
            v.union([
              CompilerExactRational,
              v.strictObject({
                radicals: v.array(
                  v.strictObject({
                    coefficient: CompilerExactRational,
                    radicand: CompilerExactRational,
                  }),
                ),
              }),
            ]),
          ),
        ),
        v.description(
          "per head, in request order: the radius in sixteenths of an LDU at which the wheelset rests on it, as a rational or as a sum of coefficients times square roots of radicands, or null where it doesn't ride it",
        ),
      ),
    }),
  ),
});
export type CompilerWheelsetRides = v.InferOutput<typeof CompilerWheelsetRides>;

function vehicleInstances(vehicle: ModelVehicle): ReadonlyArray<number> {
  return [
    ...vehicle.body,
    ...vehicle.bogies.flatMap((bogie) => bogie.instances),
    ...vehicle.wheelsets.map((wheelset) => wheelset.instance),
    ...[vehicle.frontCoupler, vehicle.rearCoupler].flatMap((coupler) =>
      coupler === null ? [] : [coupler.instance],
    ),
  ];
}

export const MODEL_ROOT = -1;

export interface SubmodelTreeArrays {
  readonly parent: ArrayLike<number>;
  readonly matrices: ArrayLike<number>;
  readonly ofPart: ArrayLike<number>;
  readonly names: ReadonlyArray<string>;
}

function isInstanceIndex(value: number | undefined, below: number): boolean {
  return value !== undefined && Number.isInteger(value) && value >= MODEL_ROOT && value < below;
}

export function submodelTreeFits(tree: SubmodelTreeArrays, instanceCount: number): boolean {
  const count = tree.parent.length;
  if (
    tree.matrices.length !== count * MATRIX_FLOATS ||
    tree.names.length !== count ||
    tree.ofPart.length !== instanceCount
  ) {
    return false;
  }
  for (let n = 0; n < count; n++) {
    if (!isInstanceIndex(tree.parent[n], n)) return false;
  }
  for (let i = 0; i < instanceCount; i++) {
    if (!isInstanceIndex(tree.ofPart[i], count)) return false;
  }
  return true;
}

const SubmodelTree = v.object({
  parent: v.array(Integer),
  matrices: v.array(Finite),
  ofPart: v.array(Integer),
  names: v.array(v.string()),
});

export const ModelFileUndrawn = v.pipe(
  v.object({
    sections: v.string(),
    names: v.array(v.string()),
    at: v.array(Count),
    part: v.array(Count),
    color: v.array(Integer),
    matrix: v.array(Finite),
    transform: v.array(Finite),
    submodel: v.array(Integer),
    rest: v.array(v.object({ bounds: Bounds, studs: v.array(Finite) })),
    lattice: v.nullable(ModelLattice),
    cover: ModelFileCover,
  }),
  v.check(
    ({ names, at, part, color, matrix, transform, submodel, rest }) =>
      rest.length === names.length &&
      rest.every((shape) => shape.studs.length % MATRIX_FLOATS === 0) &&
      part.length === at.length &&
      color.length === at.length &&
      submodel.length === at.length &&
      matrix.length === at.length * MATRIX_FLOATS &&
      transform.length === at.length * MATRIX_FLOATS &&
      part.every((index) => index < names.length) &&
      at.every((index, k) => k === 0 || index > (at[k - 1] ?? -1)),
    "undrawn instance columns must match and rise",
  ),
);
export type ModelFileUndrawn = v.InferOutput<typeof ModelFileUndrawn>;

export const ModelFile = v.pipe(
  v.object({
    name: v.string(),
    file: v.string(),
    source: v.string(),
    retrieved: v.string(),
    sha256: Sha256Hex,
    sections: v.array(ModelSection),
    inlinePartsResolvedToOfficial: v.array(InlinePartResolution),
    parts: v.array(v.string()),
    shapes: v.array(PartShape),
    lattice: v.nullable(ModelLattice),
    vehicles: v.array(ModelVehicle),
    vehicleIssue: v.optional(v.string()),
    cover: ModelFileCover,
    notDrawn: v.optional(v.array(NotDrawnSection)),
    lsynth: v.optional(
      v.array(
        v.strictObject({
          label: v.string(),
          color: Count,
          unverified: v.boolean(),
          provenance: v.array(v.string()),
          instances: v.array(Count),
        }),
      ),
    ),
    undrawnSource: v.optional(v.string()),
    undrawn: v.optional(ModelFileUndrawn),
    instances: v.object({
      part: v.array(Count),
      color: v.array(Integer),
      matrix: v.array(Finite),
    }),
    partTransforms: v.array(Finite),
    offGridInstances: v.optional(v.array(OffGridInstance)),
    submodels: SubmodelTree,
    authoredIdentification: v.optional(AuthoredIdentification),
  }),
  v.check(
    ({ parts, instances, partTransforms }) =>
      instances.part.length === instances.color.length &&
      instances.matrix.length === instances.part.length * MATRIX_FLOATS &&
      partTransforms.length === instances.part.length * MATRIX_FLOATS &&
      instances.part.every((index) => index < parts.length),
    "model instance arrays are inconsistent",
  ),
  v.check(
    ({ instances, submodels }) => submodelTreeFits(submodels, instances.part.length),
    "model sub-model tree is inconsistent",
  ),
  v.check(({ instances, submodels, authoredIdentification, undrawn }) => {
    const published = instances.part.length + (undrawn?.at.length ?? 0);
    return (
      authoredIdentification === undefined ||
      ([authoredIdentification.rows, authoredIdentification.excludedRotated].every((lines) =>
        authoredLinesFit(lines, published, submodels.parent.length),
      ) &&
        carriedPartsFit(authoredIdentification.carried, published))
    );
  }, "authored identification names an instance or placement the model doesn't have"),
  v.check(
    ({ parts, shapes }) =>
      shapes.length === parts.length && shapes.every((shape, i) => shape.id === parts[i]),
    "model shapes do not follow its part list",
  ),
  v.check(
    ({ vehicles, instances }) =>
      vehicles.every((vehicle) =>
        vehicleInstances(vehicle).every((index) => index < instances.part.length),
      ),
    "a vehicle names an instance the model does not have",
  ),
  v.check(
    ({ cover, instances }) =>
      (cover.cells?.footing.instance ?? []).every((index) => index < instances.part.length),
    "a footing cell names an instance the model does not have",
  ),
);
export type ModelFile = v.InferOutput<typeof ModelFile>;

const LdrawSource = v.object({
  path: v.string(),
  author: v.string(),
  license: v.nullable(v.string()),
});

export const PartExtras = v.object({
  unit: v.literal("LDU"),
  upAxis: v.literal("+Y"),
  ldraw: v.object({
    file: v.string(),
    name: v.string(),
    title: v.string(),
    author: v.string(),
    license: v.nullable(v.string()),
    ldrawOrg: v.nullable(v.string()),
    note: v.string(),
  }),
  sources: v.array(LdrawSource),
  studs: v.array(StudRecord),
  bounds: Bounds,
  technic: v.optional(PartTechnic),
  rolling: v.optional(PartRolling),
  topSurface: v.optional(PartTopSurface),
});
export type PartExtras = v.InferOutput<typeof PartExtras>;

const GltfIndex = Count;

const GltfPrimitive = v.object({
  attributes: v.object({ POSITION: GltfIndex, NORMAL: GltfIndex }),
  indices: GltfIndex,
  mode: Integer,
  extras: v.object({ ldrawColor: Integer }),
});
type GltfPrimitive = v.InferOutput<typeof GltfPrimitive>;

export const GltfAccessor = v.object({
  bufferView: GltfIndex,
  componentType: Integer,
  count: Count,
  type: v.picklist(["SCALAR", "VEC3"]),
  min: v.optional(Vec3),
  max: v.optional(Vec3),
});
export type GltfAccessor = v.InferOutput<typeof GltfAccessor>;

export const GltfBufferView = v.object({
  buffer: GltfIndex,
  byteOffset: Count,
  byteLength: Count,
  target: Integer,
});
export type GltfBufferView = v.InferOutput<typeof GltfBufferView>;

export const GltfDocument = v.object({
  asset: v.object({ version: v.literal("2.0"), generator: v.string() }),
  scene: GltfIndex,
  scenes: v.array(v.object({ nodes: v.array(GltfIndex) })),
  nodes: v.array(v.object({ mesh: GltfIndex, name: v.string() })),
  meshes: v.array(v.object({ name: v.string(), primitives: v.array(GltfPrimitive) })),
  accessors: v.array(GltfAccessor),
  bufferViews: v.array(GltfBufferView),
  buffers: v.array(v.object({ byteLength: Count })),
  extras: PartExtras,
});
export type GltfDocument = v.InferOutput<typeof GltfDocument>;

export const MeshGltfDocument = v.omit(GltfDocument, ["extras"]);
export type MeshGltfDocument = v.InferOutput<typeof MeshGltfDocument>;

const FarMeshExtras = v.object({
  unit: v.literal("LDU"),
  upAxis: v.literal("+Y"),
  model: v.string(),
  ldraw: v.object({
    file: v.string(),
    name: v.string(),
    source: v.string(),
    authors: v.array(v.string()),
    licenses: v.array(v.string()),
    sections: v.array(ModelSection),
    note: v.string(),
    sources: v.pipe(v.array(LdrawSource), v.minLength(1)),
  }),
  voxels: v.object({
    cellLdu: IntegerVec3,
    cellMarginLdu: Finite,
    origin: IntegerVec3,
    dims: CountVec3,
    count: Count,
    cellIndex: v.string(),
    geometry: v.string(),
  }),
  arrays: v.object({ voxelCells: GltfIndex, voxelColors: GltfIndex }),
});
type FarMeshExtras = v.InferOutput<typeof FarMeshExtras>;

export const FarMeshGltfDocument = v.object({ ...GltfDocument.entries, extras: FarMeshExtras });
export type FarMeshGltfDocument = v.InferOutput<typeof FarMeshGltfDocument>;

export const RUNNING_GEAR_OVERRIDE_VERSION = 2;
const MODEL_FRAME_OVERRIDE_VERSION = 1;

export const BogieOverride = v.strictObject({ instances: v.array(Count), pivot: Vec3 });
export type BogieOverride = v.InferOutput<typeof BogieOverride>;

export const CouplerOverride = v.strictObject({ instance: Count, face: Vec3 });
export type CouplerOverride = v.InferOutput<typeof CouplerOverride>;

export const VehicleOverride = v.strictObject({
  vehicle: Count,
  bogies: v.optional(v.array(BogieOverride)),
  couplers: v.optional(v.array(CouplerOverride)),
});
export type VehicleOverride = v.InferOutput<typeof VehicleOverride>;

export const RunningGearOverride = v.strictObject({
  version: v.picklist([RUNNING_GEAR_OVERRIDE_VERSION, MODEL_FRAME_OVERRIDE_VERSION]),
  modelSha256: Sha256Hex,
  model: v.string(),
  vehicles: v.array(VehicleOverride),
});
export type RunningGearOverride = v.InferOutput<typeof RunningGearOverride>;

export const PaletteModel = v.strictObject({
  name: v.string(),
  origin: ModelOrigin,
  file: v.string(),
  sha256: Sha256Hex,
  source: v.string(),
  retrieved: v.string(),
  notDrawn: v.optional(v.array(v.strictObject({ section: v.string(), reason: v.string() }))),
  set: v.optional(v.strictObject(ModelSet.entries)),
  identifyAuthored: v.optional(v.literal(true)),
});
export type PaletteModel = v.InferOutput<typeof PaletteModel>;

export const AuditGroup = v.strictObject({ group: v.string(), parts: v.array(v.string()) });
export type AuditGroup = v.InferOutput<typeof AuditGroup>;

export const GithubMirror = v.strictObject(BundleSource.entries);
export type GithubMirror = v.InferOutput<typeof GithubMirror>;

export const GithubArchive = v.strictObject({
  kind: v.literal("github-archive"),
  repo: v.string(),
  commit: v.string(),
  root: v.string(),
});
export type GithubArchive = v.InferOutput<typeof GithubArchive>;

export const SectionVocabularyFile = v.strictObject({
  source: GithubArchive,
  archive: v.strictObject({ file: v.string(), sha256: Sha256Hex }),
  license: v.string(),
  attribution: v.array(v.string()),
  ...SectionVocabulary.entries,
});
export type SectionVocabularyFile = v.InferOutput<typeof SectionVocabularyFile>;

export const RecordPackRef = v.strictObject({
  file: v.string(),
  parts: v.pipe(v.array(v.string()), v.minLength(1), v.readonly()),
});
export type RecordPackRef = v.InferOutput<typeof RecordPackRef>;

export const LIBRARY_CONNECTORS_FORMAT = 1;
export const LIBRARY_CONNECTORS_INDEX_FILE = "library-connectors.json";

export const LibraryConnectorsIndex = v.strictObject({
  format: v.literal(LIBRARY_CONNECTORS_FORMAT),
  ldraw: GithubMirror,
  shadow: GithubArchive,
  sectionVocabulary: Sha256Hex,
  connectivity: v.strictObject({ file: v.string() }),
  connectors: v.strictObject({ file: v.string() }),
  packs: v.optional(v.pipe(v.array(RecordPackRef), v.readonly())),
});
export type LibraryConnectorsIndex = v.InferOutput<typeof LibraryConnectorsIndex>;

export const PartConnectorRecords = v.strictObject({
  connectivity: v.nullable(ConnectorRecordFile),
  connectors: v.nullable(ConnectorRecordFile),
});
export type PartConnectorRecords = v.InferOutput<typeof PartConnectorRecords>;

export const LibraryConnectorsPack = v.strictObject({
  parts: v.record(v.string(), PartConnectorRecords),
});
export type LibraryConnectorsPack = v.InferOutput<typeof LibraryConnectorsPack>;

export const LibraryConnectorsPin = v.strictObject({
  index: LibraryConnectorsIndexRef,
  parts: Count,
  records: v.strictObject({ connectivity: Count, connectors: Count }),
  faces: v.strictObject({ connectivity: Count, connectors: Count }),
  partsWithPieces: Count,
});
export type LibraryConnectorsPin = v.InferOutput<typeof LibraryConnectorsPin>;

export const SHADOW_LIBRARY_FORMAT = 1;
export const SHADOW_LIBRARY_INDEX_FILE = "shadow-library.json";

const AddressedFiles = v.record(v.string(), v.string());

export const ShadowLibraryIndex = v.strictObject({
  format: v.literal(SHADOW_LIBRARY_FORMAT),
  source: GithubArchive,
  license: v.literal(CONNECTIVITY_LICENSE),
  attribution: v.array(v.string()),
  shadow: AddressedFiles,
  patches: AddressedFiles,
  patchManifest: v.strictObject({ file: v.string() }),
  licenseText: v.strictObject({ file: v.string() }),
});
export type ShadowLibraryIndex = v.InferOutput<typeof ShadowLibraryIndex>;

export const ShadowLibraryPin = v.strictObject({
  index: ShadowLibraryIndexRef,
  archive: v.strictObject({ file: v.string(), sha256: Sha256Hex }),
  patchManifest: Sha256Hex,
  files: v.strictObject({ shadow: Count, patches: Count }),
});
export type ShadowLibraryPin = v.InferOutput<typeof ShadowLibraryPin>;

export const CatalogLocation = v.variant("kind", [GithubMirror, GithubArchive]);
export type CatalogLocation = v.InferOutput<typeof CatalogLocation>;

export const LdrawLibraryIndex = v.strictObject({
  format: v.literal(1),
  source: GithubMirror,
  archive: v.strictObject({ file: v.string(), sha256: Sha256Hex }),
  files: v.record(v.string(), Sha256Hex),
});
export type LdrawLibraryIndex = v.InferOutput<typeof LdrawLibraryIndex>;

export const LIBRARY_BAKE_FORMAT = 1;

export const LibraryBakeOptions = v.strictObject({
  studPrimitives: StringList,
  unofficialAllowlist: StringList,
  primitives: PrimitiveConnectorTable,
  colors: v.optional(CompilerColors),
});
export type LibraryBakeOptions = v.InferOutput<typeof LibraryBakeOptions>;

export const LibraryBakePart = v.strictObject({
  record: v.string(),
  glb: v.string(),
  glyph: v.optional(v.string()),
  glyphIssue: v.optional(v.string()),
});
export type LibraryBakePart = v.InferOutput<typeof LibraryBakePart>;

export const LIBRARY_BAKE_BUCKETS = 256;
export const LIBRARY_BAKE_INDEX_FILE = "library-bake.json";
const CONTENT_DIGEST_HEX_DIGITS = 16;
const ADDRESSED_NAME = /\.(?<digest>[0-9a-f]{16})(?<extension>\.[^./]+)$/u;

export function contentAddressedFile(file: string, sha256: string): string {
  const dot = file.lastIndexOf(".");
  const stem = dot < 0 ? file : file.slice(0, dot);
  const extension = dot < 0 ? "" : file.slice(dot);
  return `${stem}.${sha256.slice(0, CONTENT_DIGEST_HEX_DIGITS)}${extension}`;
}

export function contentDigestOf(file: string): string | null {
  return ADDRESSED_NAME.exec(file)?.groups?.["digest"] ?? null;
}
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export function libraryBakeBucket(partId: string): number {
  let hash = FNV_OFFSET;
  for (let unit = 0; unit < partId.length; unit++) {
    hash = Math.imul(hash ^ partId.charCodeAt(unit), FNV_PRIME) >>> 0;
  }
  return hash % LIBRARY_BAKE_BUCKETS;
}

export const LibraryBakeBucket = v.strictObject({
  bucket: v.pipe(Count, v.maxValue(LIBRARY_BAKE_BUCKETS - 1)),
  parts: v.record(v.string(), LibraryBakePart),
  rollingDiagnostics: v.optional(RollingDiagnosticsRef),
});
export type LibraryBakeBucket = v.InferOutput<typeof LibraryBakeBucket>;

export const LIBRARY_BAKE_PACK_LISTING = "parts.json";

export const LibraryBakePack = v.strictObject({
  parts: v.record(v.string(), LibraryBakePart),
});
export type LibraryBakePack = v.InferOutput<typeof LibraryBakePack>;

export const LibraryBakeIndex = v.strictObject({
  format: v.literal(LIBRARY_BAKE_FORMAT),
  source: GithubMirror,
  options: LibraryBakeOptions,
  licenses: StringList,
  buckets: v.pipe(v.array(v.string()), v.length(LIBRARY_BAKE_BUCKETS), v.readonly()),
  failed: v.record(v.string(), v.string()),
  packs: v.optional(v.pipe(v.array(RecordPackRef), v.readonly())),
});
export type LibraryBakeIndex = v.InferOutput<typeof LibraryBakeIndex>;

export const LibraryBakePin = v.strictObject({
  index: LibraryBakeIndexRef,
  parts: Count,
  records: Count,
  failed: Count,
});
export type LibraryBakePin = v.InferOutput<typeof LibraryBakePin>;

export const CatalogSourceUse = v.picklist([
  "crosswalk",
  "inventory-check",
  "categories",
  "connectors",
  "sets",
]);
export type CatalogSourceUse = v.InferOutput<typeof CatalogSourceUse>;

export const CatalogSource = v.strictObject({
  name: v.string(),
  use: CatalogSourceUse,
  describes: v.string(),
  source: CatalogLocation,
  files: v.array(v.string()),
});
export type CatalogSource = v.InferOutput<typeof CatalogSource>;

export const PaletteTrackBrushSystem = v.strictObject({
  system: NamedTrackSystem,
  evidence: v.array(
    v.strictObject({
      piece: v.string(),
      rebrickable: v.string(),
      sets: v.pipe(Count, v.minValue(1)),
    }),
  ),
});
export type PaletteTrackBrushSystem = v.InferOutput<typeof PaletteTrackBrushSystem>;

export const PaletteTrackBrushColor = v.strictObject({
  ldraw: Integer,
  pieces: v.array(v.strictObject({ piece: v.string(), elements: v.array(v.string()) })),
});
export type PaletteTrackBrushColor = v.InferOutput<typeof PaletteTrackBrushColor>;

export const PaletteTrackBrush = v.pipe(
  v.strictObject({
    name: v.pipe(v.string(), v.minLength(1)),
    theme: Count,
    aliases: v.optional(v.array(v.string())),
    themePath: v.optional(v.array(v.string())),
    sets: v.optional(Count),
    systems: v.optional(v.array(PaletteTrackBrushSystem)),
    colors: v.optional(v.array(PaletteTrackBrushColor)),
  }),
  v.description(
    "a track brush: its name and the Rebrickable theme whose sets define it are written by hand; cli.ts track-brushes derives the rest from the S13 export and the track catalog: the theme's path and set count, the catalog systems whose pieces those sets hold (with the pieces and set counts as evidence), and the colours the brush's straight was produced in, each with the brush's pieces produced in it and their elements",
  ),
);
export type PaletteTrackBrush = v.InferOutput<typeof PaletteTrackBrush>;

export const Palette = v.strictObject({
  source: BundleSource,
  config: v.array(v.string()),
  unofficialAllowlist: v.array(v.string()),
  parts: v.array(
    v.strictObject({
      id: v.string(),
      displayColor: v.optional(v.strictObject(DisplayColor.entries)),
      producedColors: v.optional(
        v.strictObject({
          ...ProducedColors.entries,
          colors: v.array(v.strictObject(ProducedColors.entries.colors.item.entries)),
        }),
      ),
    }),
  ),
  omrSource: BundleSource,
  models: v.array(PaletteModel),
  audit: v.array(AuditGroup),
  connectivitySource: BundleSource,
  producedColorSource: v.optional(v.string()),
  catalogSources: v.array(CatalogSource),
  trackBrushSource: v.optional(v.string()),
  trackBrushes: v.optional(v.array(PaletteTrackBrush)),
});
export type Palette = v.InferOutput<typeof Palette>;

export const FixtureModels = v.strictObject({ models: v.array(PaletteModel) });
export type FixtureModels = v.InferOutput<typeof FixtureModels>;

export {
  CrossingRamp,
  CrossingTrackSystem,
  LevelCrossingFacts,
  OUTLINE_UNITS_PER_LDU,
  PlanAxis,
  PlanBox,
  PlanOutline,
  PlanPoint,
} from "./level-crossing.ts";

export { decodePlanGlyph, type PlanGlyph } from "./glyph.ts";
export { packSortedPaths, unpackSortedPaths } from "./sorted-paths.ts";
export { decodeCatalogPack, encodeCatalogPack, type CatalogPackFiles } from "./catalog-pack.ts";

export { ElementExistence, NO_ELEMENT_FAMILY, REBRICKABLE_ANY_COLOR } from "./element-existence.ts";
