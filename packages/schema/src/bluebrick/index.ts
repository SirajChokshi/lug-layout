import { ZETA16_COEFFICIENT_COUNT, ZETA16_ORDER, isCanonicalExactDecimalText } from "@brr/math";
import * as v from "valibot";

const BLUEBRICK_NEWEST_FORMAT = 9;
const OPAQUE_PERCENT = 100;
const UINT32_MAX = 0xffff_ffff;
const RGB_MAX = 0xff_ffff;
const UINT64_MAX = 2n ** 64n - 1n;

const Integer = v.pipe(v.number(), v.integer());
const Index = v.pipe(Integer, v.minValue(0));
const Finite = v.pipe(v.number(), v.finite());

function list<const TItem extends v.GenericSchema>(item: TItem) {
  return v.pipe(v.array(item), v.readonly());
}

export const BlueBrickDecimal = v.pipe(
  v.string(),
  v.check(
    (text) => isCanonicalExactDecimalText(text),
    "must be an exact decimal written canonically",
  ),
  v.description(
    "a decimal exactly as the .bbm printed it, written canonically: studs for positions and sizes, degrees for orientations; read with @brr/math parseExactDecimal",
  ),
);
export type BlueBrickDecimal = v.InferOutput<typeof BlueBrickDecimal>;

const BlueBrickId = v.pipe(
  v.string(),
  v.regex(/^(?:0|[1-9]\d*)$/u, "must be a whole number written canonically"),
  v.check((id) => BigInt(id) <= UINT64_MAX, "must fit in 64 bits"),
  v.description("a BlueBrick item id: an unsigned 64-bit integer, kept as text"),
);
type BlueBrickId = v.InferOutput<typeof BlueBrickId>;

export const BlueBrickColor = v.variant("kind", [
  v.strictObject({ kind: v.literal("named"), name: v.string() }),
  v.strictObject({
    kind: v.literal("argb"),
    argb: v.pipe(Integer, v.minValue(0), v.maxValue(UINT32_MAX)),
  }),
]);
export type BlueBrickColor = v.InferOutput<typeof BlueBrickColor>;

const BlueBrickFont = v.strictObject({
  family: v.string(),
  size: Finite,
  bold: v.boolean(),
  italic: v.boolean(),
  underline: v.boolean(),
  strikeout: v.boolean(),
});
type BlueBrickFont = v.InferOutput<typeof BlueBrickFont>;

const BlueBrickRect = v.strictObject({
  x: BlueBrickDecimal,
  y: BlueBrickDecimal,
  width: BlueBrickDecimal,
  height: BlueBrickDecimal,
});
type BlueBrickRect = v.InferOutput<typeof BlueBrickRect>;

export const BlueBrickPoint = v.strictObject({ x: BlueBrickDecimal, y: BlueBrickDecimal });
export type BlueBrickPoint = v.InferOutput<typeof BlueBrickPoint>;

const BlueBrickConnectionRef = v.strictObject({
  layer: Index,
  brick: Index,
  connection: Index,
});
type BlueBrickConnectionRef = v.InferOutput<typeof BlueBrickConnectionRef>;

export const BlueBrickBrickRef = v.strictObject({ layer: Index, brick: Index });
export type BlueBrickBrickRef = v.InferOutput<typeof BlueBrickBrickRef>;

const BlueBrickGroup = v.strictObject({
  id: BlueBrickId,
  part: v.nullable(v.string()),
  parent: v.nullable(Index),
});
type BlueBrickGroup = v.InferOutput<typeof BlueBrickGroup>;

const LayerEntries = {
  id: v.nullable(BlueBrickId),
  name: v.string(),
  visible: v.boolean(),
  opacity: v.pipe(Integer, v.minValue(0), v.maxValue(OPAQUE_PERCENT)),
  hull: v.nullable(
    v.strictObject({ visible: v.boolean(), color: BlueBrickColor, thickness: Integer }),
  ),
};

const IndexLabels = v.picklist(["letters", "numbers"]);
const Stroke = v.strictObject({ color: BlueBrickColor, thickness: Finite });

const BlueBrickGridLayer = v.strictObject({
  ...LayerEntries,
  kind: v.literal("grid"),
  lines: Stroke,
  subLines: Stroke,
  cellSize: Integer,
  subdivisions: Integer,
  showLines: v.nullable(v.boolean()),
  showSubLines: v.boolean(),
  cellIndex: v.strictObject({
    shown: v.boolean(),
    font: BlueBrickFont,
    color: BlueBrickColor,
    columns: IndexLabels,
    rows: IndexLabels,
    origin: v.strictObject({ x: Integer, y: Integer }),
  }),
});
type BlueBrickGridLayer = v.InferOutput<typeof BlueBrickGridLayer>;

const BlueBrickConnection = v.strictObject({
  id: BlueBrickId,
  link: v.nullable(BlueBrickConnectionRef),
});
type BlueBrickConnection = v.InferOutput<typeof BlueBrickConnection>;

const BlueBrickBrick = v.strictObject({
  id: v.nullable(BlueBrickId),
  part: v.string(),
  area: BlueBrickRect,
  orientation: BlueBrickDecimal,
  altitude: BlueBrickDecimal,
  activeConnection: Integer,
  group: v.nullable(Index),
  connections: list(BlueBrickConnection),
});
type BlueBrickBrick = v.InferOutput<typeof BlueBrickBrick>;

export const BlueBrickBrickLayer = v.strictObject({
  ...LayerEntries,
  kind: v.literal("brick"),
  showElevation: v.boolean(),
  bricks: list(BlueBrickBrick),
  groups: list(BlueBrickGroup),
});
export type BlueBrickBrickLayer = v.InferOutput<typeof BlueBrickBrickLayer>;

export const BlueBrickAreaLayer = v.strictObject({
  ...LayerEntries,
  kind: v.literal("area"),
  cellSize: Integer,
  cells: list(
    v.strictObject({
      x: Integer,
      y: Integer,
      rgb: v.pipe(Integer, v.minValue(0), v.maxValue(RGB_MAX)),
    }),
  ),
});
export type BlueBrickAreaLayer = v.InferOutput<typeof BlueBrickAreaLayer>;

export const BlueBrickTextCell = v.strictObject({
  area: BlueBrickRect,
  group: v.nullable(Index),
  text: v.string(),
  orientation: BlueBrickDecimal,
  color: BlueBrickColor,
  font: BlueBrickFont,
  alignment: v.picklist(["near", "center", "far"]),
});
export type BlueBrickTextCell = v.InferOutput<typeof BlueBrickTextCell>;

const BlueBrickTextLayer = v.strictObject({
  ...LayerEntries,
  kind: v.literal("text"),
  texts: list(BlueBrickTextCell),
  groups: list(BlueBrickGroup),
});
type BlueBrickTextLayer = v.InferOutput<typeof BlueBrickTextLayer>;

const RulerEntries = {
  area: BlueBrickRect,
  group: v.nullable(Index),
  color: BlueBrickColor,
  lineThickness: Finite,
  showDistance: v.boolean(),
  showUnit: v.boolean(),
  guideline: v.strictObject({
    color: BlueBrickColor,
    thickness: Finite,
    dashPattern: list(Finite),
  }),
  unit: v.picklist(["stud", "ldu", "straightTrack", "module", "meter", "feet"]),
  measureFont: BlueBrickFont,
  measureColor: BlueBrickColor,
};

export const BlueBrickRuler = v.variant("shape", [
  v.strictObject({
    ...RulerEntries,
    shape: v.literal("linear"),
    from: BlueBrickPoint,
    to: BlueBrickPoint,
    fromAttachment: v.nullable(BlueBrickBrickRef),
    toAttachment: v.nullable(BlueBrickBrickRef),
    offset: BlueBrickDecimal,
    allowOffset: v.boolean(),
  }),
  v.strictObject({
    ...RulerEntries,
    shape: v.literal("circular"),
    center: BlueBrickPoint,
    radius: BlueBrickDecimal,
    attachment: v.nullable(BlueBrickBrickRef),
  }),
]);
export type BlueBrickRuler = v.InferOutput<typeof BlueBrickRuler>;

const BlueBrickRulerLayer = v.strictObject({
  ...LayerEntries,
  kind: v.literal("ruler"),
  rulers: list(BlueBrickRuler),
  groups: list(BlueBrickGroup),
});
type BlueBrickRulerLayer = v.InferOutput<typeof BlueBrickRulerLayer>;

export const BlueBrickLayer = v.variant("kind", [
  BlueBrickGridLayer,
  BlueBrickBrickLayer,
  BlueBrickAreaLayer,
  BlueBrickTextLayer,
  BlueBrickRulerLayer,
]);
export type BlueBrickLayer = v.InferOutput<typeof BlueBrickLayer>;

const BlueBrickReadIssue = v.variant("kind", [
  v.strictObject({ kind: v.literal("skippedLayer"), position: Index, layerType: v.string() }),
  v.strictObject({
    kind: v.literal("duplicateId"),
    id: BlueBrickId,
    holder: v.picklist(["connection", "brick"]),
  }),
  v.strictObject({ kind: v.literal("duplicateGroup"), layer: Index, id: BlueBrickId }),
  v.strictObject({ kind: v.literal("groupCycle"), layer: Index, group: Index }),
  v.strictObject({
    kind: v.literal("danglingLink"),
    from: BlueBrickConnectionRef,
    target: BlueBrickId,
  }),
  v.strictObject({
    kind: v.literal("unreciprocatedLink"),
    from: BlueBrickConnectionRef,
    to: BlueBrickConnectionRef,
  }),
  v.strictObject({
    kind: v.literal("danglingAttachment"),
    layer: Index,
    ruler: Index,
    end: v.picklist(["from", "to", "center"]),
    target: BlueBrickId,
  }),
]);
type BlueBrickReadIssue = v.InferOutput<typeof BlueBrickReadIssue>;

const BlueBrickMapShape = v.strictObject({
  version: v.pipe(Integer, v.minValue(0), v.maxValue(BLUEBRICK_NEWEST_FORMAT)),
  properties: v.strictObject({
    author: v.string(),
    lug: v.string(),
    event: v.string(),
    date: v.strictObject({ year: Integer, month: Integer, day: Integer }),
    comment: v.string(),
    background: v.nullable(BlueBrickColor),
  }),
  layers: list(BlueBrickLayer),
  issues: list(BlueBrickReadIssue),
});
type BlueBrickMapShape = v.InferOutput<typeof BlueBrickMapShape>;

type Layers = BlueBrickMapShape["layers"];

function brickLayer(layers: Layers, layer: number): BlueBrickBrickLayer | null {
  const found = layers[layer];
  return found?.kind === "brick" ? found : null;
}

function connectionAt(layers: Layers, at: BlueBrickConnectionRef): BlueBrickConnection | null {
  return brickLayer(layers, at.layer)?.bricks[at.brick]?.connections[at.connection] ?? null;
}

function sameConnection(a: BlueBrickConnectionRef, b: BlueBrickConnectionRef): boolean {
  return a.layer === b.layer && a.brick === b.brick && a.connection === b.connection;
}

function linksReciprocate(layers: Layers): boolean {
  return layers.every(
    (layer, index) =>
      layer.kind !== "brick" ||
      layer.bricks.every((brick, brickIndex) =>
        brick.connections.every((connection, connectionIndex) => {
          if (connection.link === null) return true;
          const from = { layer: index, brick: brickIndex, connection: connectionIndex };
          const back = connectionAt(layers, connection.link)?.link ?? null;
          return (
            !sameConnection(connection.link, from) && back !== null && sameConnection(back, from)
          );
        }),
      ),
  );
}

function groupsOf(layer: BlueBrickLayer): ReadonlyArray<BlueBrickGroup> {
  return layer.kind === "brick" || layer.kind === "text" || layer.kind === "ruler"
    ? layer.groups
    : [];
}

function membersOf(layer: BlueBrickLayer): ReadonlyArray<{ readonly group: number | null }> {
  switch (layer.kind) {
    case "brick":
      return layer.bricks;
    case "text":
      return layer.texts;
    case "ruler":
      return layer.rulers;
    case "grid":
    case "area":
      return [];
    default: {
      const unhandled: never = layer;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

const UNWALKED = 0;
const ON_THIS_WALK = 1;
const ROOTED = 2;

function parentsEndAtRoots(groups: ReadonlyArray<BlueBrickGroup>): boolean {
  const walked = new Uint8Array(groups.length);
  for (let start = 0; start < groups.length; start += 1) {
    const walk: number[] = [];
    let current: number | null = start;
    while (current !== null && walked[current] === UNWALKED) {
      walked[current] = ON_THIS_WALK;
      walk.push(current);
      current = groups[current]?.parent ?? null;
    }
    if (current !== null && walked[current] === ON_THIS_WALK) return false;
    for (const group of walk) walked[group] = ROOTED;
  }
  return true;
}

function groupsAreTrees(layers: Layers): boolean {
  return layers.every((layer) => {
    const groups = groupsOf(layer);
    const inRange = (group: number | null): boolean => group === null || group < groups.length;
    if (!membersOf(layer).every((member) => inRange(member.group))) return false;
    if (!groups.every((group) => inRange(group.parent))) return false;
    return parentsEndAtRoots(groups);
  });
}

function namesBrick(layers: Layers, at: BlueBrickBrickRef | null): boolean {
  return at === null || brickLayer(layers, at.layer)?.bricks[at.brick] !== undefined;
}

function attachmentsNameBricks(layers: Layers): boolean {
  return layers.every(
    (layer) =>
      layer.kind !== "ruler" ||
      layer.rulers.every((ruler) =>
        ruler.shape === "linear"
          ? namesBrick(layers, ruler.fromAttachment) && namesBrick(layers, ruler.toAttachment)
          : namesBrick(layers, ruler.attachment),
      ),
  );
}

function issueNamesWhatTheMapHas(layers: Layers, issue: BlueBrickReadIssue): boolean {
  switch (issue.kind) {
    case "skippedLayer":
    case "duplicateId":
      return true;
    case "duplicateGroup":
      return layers[issue.layer] !== undefined;
    case "groupCycle": {
      const layer = layers[issue.layer];
      return layer !== undefined && groupsOf(layer)[issue.group] !== undefined;
    }
    case "danglingLink":
      return connectionAt(layers, issue.from) !== null;
    case "unreciprocatedLink":
      return connectionAt(layers, issue.from) !== null && connectionAt(layers, issue.to) !== null;
    case "danglingAttachment": {
      const layer = layers[issue.layer];
      const ruler = layer?.kind === "ruler" ? layer.rulers[issue.ruler] : undefined;
      return ruler !== undefined && (ruler.shape === "linear") === (issue.end !== "center");
    }
    default: {
      const unhandled: never = issue;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

export const BlueBrickMap = v.pipe(
  BlueBrickMapShape,
  v.check(
    (map) => linksReciprocate(map.layers),
    "every connection link names another connection on a brick layer that links back to it",
  ),
  v.check(
    (map) => groupsAreTrees(map.layers),
    "every group membership and parent names a group of the same layer, and no group is its own ancestor",
  ),
  v.check(
    (map) => attachmentsNameBricks(map.layers),
    "every ruler attachment names a brick on a brick layer",
  ),
  v.check(
    (map) => map.issues.every((issue) => issueNamesWhatTheMapHas(map.layers, issue)),
    "every read issue names layers, bricks, connections, groups and rulers the map has",
  ),
);
export type BlueBrickMap = v.InferOutput<typeof BlueBrickMap>;

const BlueBrickRejectionKind = v.picklist(["notXml", "notMap", "newerVersion", "malformed"]);
type BlueBrickRejectionKind = v.InferOutput<typeof BlueBrickRejectionKind>;

export const BlueBrickRead = v.variant("status", [
  v.strictObject({ status: v.literal("read"), map: BlueBrickMap }),
  v.strictObject({
    status: v.literal("rejected"),
    kind: BlueBrickRejectionKind,
    message: v.string(),
  }),
]);
export type BlueBrickRead = v.InferOutput<typeof BlueBrickRead>;

const IntegerText = v.pipe(v.string(), v.regex(/^-?\d+$/u));
const Studs = v.pipe(Finite, v.minValue(0));

export const BlueBrickPose = v.strictObject({
  coefficients: v.pipe(v.array(IntegerText), v.length(ZETA16_COEFFICIENT_COUNT), v.readonly()),
  heading: v.pipe(Integer, v.minValue(0), v.maxValue(ZETA16_ORDER - 1)),
});
export type BlueBrickPose = v.InferOutput<typeof BlueBrickPose>;

export const BlueBrickRelayTarget = v.variant("kind", [
  v.strictObject({ kind: v.literal("track"), layer: Index, brick: Index, piece: Index }),
  v.strictObject({ kind: v.literal("part"), layer: Index, brick: Index, part: Index }),
]);
export type BlueBrickRelayTarget = v.InferOutput<typeof BlueBrickRelayTarget>;

export const BlueBrickRelayPiece = v.strictObject({
  connectors: list(
    v.strictObject({
      coefficients: v.pipe(v.array(IntegerText), v.length(ZETA16_COEFFICIENT_COUNT), v.readonly()),
      heading: Integer,
    }),
  ),
  hull: v.pipe(
    list(Finite),
    v.check((hull) => hull.length % 2 === 0, "must hold x, z pairs"),
  ),
  frame: v.pipe(v.tuple([Finite, Finite]), v.readonly()),
});
export type BlueBrickRelayPiece = v.InferOutput<typeof BlueBrickRelayPiece>;

export const BlueBrickRelayPart = v.strictObject({
  plan: v.pipe(
    v.tuple([Finite, Finite, Finite, Finite]),
    v.readonly(),
    v.description("the placeable's plan box in its own frame, LDU: min x, min z, max x, max z"),
  ),
});
export type BlueBrickRelayPart = v.InferOutput<typeof BlueBrickRelayPart>;

export const BlueBrickRelayQuery = v.strictObject({
  targets: list(BlueBrickRelayTarget),
  pieces: list(BlueBrickRelayPiece),
  parts: list(BlueBrickRelayPart),
});
export type BlueBrickRelayQuery = v.InferOutput<typeof BlueBrickRelayQuery>;

export const BlueBrickRelayIssue = v.variant("kind", [
  v.strictObject({
    kind: v.literal("unpaired"),
    from: BlueBrickConnectionRef,
    to: BlueBrickConnectionRef,
  }),
  v.strictObject({
    kind: v.literal("ambiguous"),
    from: BlueBrickConnectionRef,
    to: BlueBrickConnectionRef,
  }),
  v.strictObject({
    kind: v.literal("notClosing"),
    from: BlueBrickConnectionRef,
    to: BlueBrickConnectionRef,
    gapStuds: Studs,
  }),
  v.strictObject({
    kind: v.literal("altitude"),
    brick: BlueBrickBrickRef,
    altitude: BlueBrickDecimal,
  }),
  v.strictObject({
    kind: v.literal("notQuarterTurn"),
    brick: BlueBrickBrickRef,
    orientation: BlueBrickDecimal,
  }),
]);
export type BlueBrickRelayIssue = v.InferOutput<typeof BlueBrickRelayIssue>;

export const BlueBrickRelay = v.strictObject({
  components: list(
    v.strictObject({
      pieces: v.pipe(
        list(
          v.strictObject({
            brick: BlueBrickBrickRef,
            piece: Index,
            placement: BlueBrickPose,
            shiftStuds: Studs,
          }),
        ),
        v.minLength(1),
      ),
      turnDegrees: Finite,
      shiftStuds: Studs,
    }),
  ),
  parts: list(
    v.strictObject({
      brick: BlueBrickBrickRef,
      part: Index,
      x: Integer,
      z: Integer,
      rot: v.picklist([0, 1, 2, 3]),
      shiftStuds: Studs,
    }),
  ),
  issues: list(BlueBrickRelayIssue),
});
export type BlueBrickRelay = v.InferOutput<typeof BlueBrickRelay>;

export const BlueBrickRelayed = v.variant("status", [
  v.strictObject({ status: v.literal("relayed"), relay: BlueBrickRelay }),
  v.strictObject({
    status: v.literal("rejected"),
    kind: BlueBrickRejectionKind,
    message: v.string(),
  }),
]);
export type BlueBrickRelayed = v.InferOutput<typeof BlueBrickRelayed>;

const Sha256 = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/u, "must be a SHA-256 in hex"));

export const BlueBrickAliasProvenance = v.strictObject({
  repo: v.string(),
  commit: v.pipe(v.string(), v.regex(/^[0-9a-f]{40}$/u, "must be a full commit SHA")),
  path: v.string(),
  sha256: Sha256,
  description: v.string(),
  imageUrl: v.string(),
});
export type BlueBrickAliasProvenance = v.InferOutput<typeof BlueBrickAliasProvenance>;

export const BlueBrickAlias = v.strictObject({
  id: v.pipe(v.string(), v.nonEmpty()),
  part: v.pipe(v.string(), v.startsWith("ldraw:")),
  bricklink: v.pipe(v.string(), v.nonEmpty()),
  bluebrick: BlueBrickAliasProvenance,
});
export type BlueBrickAlias = v.InferOutput<typeof BlueBrickAlias>;

export const BLUEBRICK_ALIAS_FORMAT = 1;

export const BlueBrickAliasFile = v.pipe(
  v.strictObject({
    format: v.literal(BLUEBRICK_ALIAS_FORMAT),
    rule: v.string(),
    aliases: list(BlueBrickAlias),
  }),
  v.check(
    ({ aliases }) => new Set(aliases.map((alias) => alias.id)).size === aliases.length,
    "names each BlueBrick part number once",
  ),
);
export type BlueBrickAliasFile = v.InferOutput<typeof BlueBrickAliasFile>;
