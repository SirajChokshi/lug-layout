import type { BricklinkPartCandidates } from "@brr/catalog";
import { STUD_LDU, pose16, type Pose16, type Rot90 } from "@brr/math";
import type {
  BlueBrickBrickRef,
  BlueBrickMap,
  BlueBrickRelay,
  BlueBrickRelayIssue,
  BlueBrickRelayPiece,
  BlueBrickRelayQuery,
  BlueBrickRelayTarget,
} from "@brr/schema/bluebrick";
import { decodeZeta16, type BundleIndex } from "@brr/schema/bundle";
import {
  BlueBrickPartMapper,
  MirrorPartResolver,
  type BlueBrickIdMapping,
} from "./bluebrick-mapping.ts";
import {
  blueBrickAreaBeyondReach,
  blueBrickAreaInRange,
  blueBrickCentre,
  blueBrickDecimalInRange,
  blueBrickNotes,
  type BlueBrickNotes,
} from "./bluebrick-notes.ts";
import type { BrickCompiler } from "./brick-compiler.ts";
import type { LdrawMirror, MirrorSource } from "./ldraw-mirror.ts";
import { bundlePartId } from "./model-import.ts";
import { BricklinkPartsCrosswalk } from "./studio-mapping.ts";

function blueBrickTooFar(drawnAs: string): string {
  return `${drawnAs} is drawn too far out to place`;
}

interface BlueBrickTrackPieces {
  readonly parts: ReadonlyArray<string>;
  readonly catalogIndex: ReadonlyArray<number>;
  readonly pieces: ReadonlyArray<BlueBrickRelayPiece>;
}

export interface BlueBrickBundle {
  readonly source: MirrorSource;
  readonly colors: ReadonlyArray<number>;
  readonly omrModels: ReadonlyArray<string>;
  readonly bricklinkParts: BricklinkPartCandidates;
  readonly aliases: Readonly<Record<string, string>>;
  readonly track: Pick<BundleIndex, "trackCatalog" | "trackShapes">;
}

export interface BlueBrickLaidPiece {
  readonly brick: BlueBrickBrickRef;
  readonly entry: number;
  readonly catalogIndex: number;
  readonly placement: Pose16;
  readonly shiftStuds: number;
}

export interface BlueBrickTrackComponent {
  readonly pieces: ReadonlyArray<BlueBrickLaidPiece>;
  readonly turnDegrees: number;
  readonly shiftStuds: number;
}

export interface BlueBrickPartBrick {
  readonly brick: BlueBrickBrickRef;
  readonly entry: number;
}

export interface BlueBrickSite {
  readonly brick: BlueBrickBrickRef;
  readonly entry: number;
  readonly x: number;
  readonly z: number;
  readonly beyondReach: boolean;
  readonly drawnAs: string;
}

export interface BlueBrickLayout {
  readonly mapping: ReadonlyArray<BlueBrickIdMapping>;
  readonly sites: ReadonlyArray<BlueBrickSite>;
  readonly track: ReadonlyArray<BlueBrickTrackComponent>;
  readonly trackIssues: ReadonlyArray<BlueBrickRelayIssue>;
  readonly parts: ReadonlyArray<BlueBrickPartBrick>;
  readonly notes: BlueBrickNotes;
}

export type BlueBrickPlan = readonly [number, number, number, number];

export interface BlueBrickPartTarget {
  readonly brick: BlueBrickBrickRef;
  readonly plan: BlueBrickPlan;
}

export interface BlueBrickPartPlacement {
  readonly brick: BlueBrickBrickRef;
  readonly x: number;
  readonly z: number;
  readonly rot: Rot90;
  readonly shiftStuds: number;
}

export interface BlueBrickPartPlacements {
  readonly placements: ReadonlyArray<BlueBrickPartPlacement>;
  readonly issues: ReadonlyArray<BlueBrickRelayIssue>;
}

const LONGEST_REASON = 600;
const REASON_START = 400;
const REASON_END = 120;
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function abridged(reason: string): string {
  if (reason.length <= LONGEST_REASON) return reason;
  const leftOut = integer.format(reason.length - REASON_START - REASON_END);
  return `${reason.slice(0, REASON_START)} … (${leftOut} characters left out) … ${reason.slice(-REASON_END)}`;
}

function blueBrickTrackPieces({
  trackCatalog,
  trackShapes,
}: BlueBrickBundle["track"]): BlueBrickTrackPieces {
  const hulls = new Map(trackShapes.map((shape) => [shape.piece, shape.hull]));
  const parts: string[] = [];
  const catalogIndex: number[] = [];
  const pieces: BlueBrickRelayPiece[] = [];
  trackCatalog.pieces.forEach((piece, index) => {
    if (parts.includes(piece.part)) return;
    const hull = hulls.get(piece.id);
    if (!hull) throw new Error(`the bundle has no track shape for ${piece.id}`);
    parts.push(piece.part);
    catalogIndex.push(index);
    pieces.push({
      connectors: piece.connectors.map(({ coefficients, heading }) => ({ coefficients, heading })),
      hull,
      frame: [piece.partFrame.xLdu, piece.partFrame.zLdu],
    });
  });
  return { parts, catalogIndex, pieces };
}

function catalogIndexOf(track: BlueBrickTrackPieces, piece: number): number {
  const index = track.catalogIndex[piece];
  if (index === undefined)
    throw new RangeError(`the re-lay laid track piece ${piece}, which wasn't sent`);
  return index;
}

function relayed(
  compiler: BrickCompiler,
  bytes: Uint8Array,
  query: BlueBrickRelayQuery,
): BlueBrickRelay {
  const reply = compiler.relayBlueBrick(bytes, query);
  if (reply.status === "rejected") throw new Error(reply.message);
  return reply.relay;
}

function readMap(compiler: BrickCompiler, bytes: Uint8Array): BlueBrickMap {
  const read = compiler.readBlueBrick(bytes);
  if (read.status === "rejected") throw new Error(abridged(read.message));
  return read.map;
}

function sortedBricks(
  map: BlueBrickMap,
  mapping: ReadonlyArray<BlueBrickIdMapping>,
  track: BlueBrickTrackPieces,
): {
  readonly targets: BlueBrickRelayTarget[];
  readonly trackEntries: Map<string, number>;
  readonly parts: BlueBrickPartBrick[];
  readonly sites: BlueBrickSite[];
} {
  const entries = new Map(mapping.map((entry, index) => [entry.id, index]));
  const trackPiece = new Map(track.parts.map((part, index) => [part, index]));
  const targets: BlueBrickRelayTarget[] = [];
  const trackEntries = new Map<string, number>();
  const parts: BlueBrickPartBrick[] = [];
  const sites: BlueBrickSite[] = [];
  map.layers.forEach((layer, layerIndex) => {
    if (layer.kind !== "brick") return;
    layer.bricks.forEach((brick, brickIndex) => {
      if (
        !blueBrickAreaInRange(brick.area) ||
        !blueBrickDecimalInRange(brick.orientation) ||
        !blueBrickDecimalInRange(brick.altitude)
      ) {
        throw new Error(blueBrickTooFar(`brick ${brickIndex + 1} on layer "${layer.name}"`));
      }
      const entry = entries.get(brick.part);
      const outcome = entry === undefined ? undefined : mapping[entry]?.outcome;
      if (entry === undefined || outcome === undefined) return;
      const at = { layer: layerIndex, brick: brickIndex };
      sites.push({
        brick: at,
        entry,
        ...blueBrickCentre(brick.area),
        beyondReach: blueBrickAreaBeyondReach(brick.area),
        drawnAs: `brick ${brickIndex + 1} on layer "${layer.name}"`,
      });
      if (outcome.kind === "model") parts.push({ brick: at, entry });
      if (outcome.kind !== "part") return;
      const piece = trackPiece.get(bundlePartId(outcome.part));
      if (piece === undefined) {
        parts.push({ brick: at, entry });
        return;
      }
      targets.push({ kind: "track", ...at, piece });
      trackEntries.set(brickKey(at), entry);
    });
  });
  return { targets, trackEntries, parts, sites };
}

function brickKey({ layer, brick }: BlueBrickBrickRef): string {
  return `${layer}/${brick}`;
}

function entryOfTrackBrick(
  trackEntries: ReadonlyMap<string, number>,
  brick: BlueBrickBrickRef,
): number {
  const entry = trackEntries.get(brickKey(brick));
  if (entry === undefined) {
    throw new Error(
      `the re-lay laid brick ${brick.brick} of layer ${brick.layer}, which wasn't a track target`,
    );
  }
  return entry;
}

export async function blueBrickLayout(
  compiler: BrickCompiler,
  mirror: LdrawMirror,
  bytes: Uint8Array,
  bundle: BlueBrickBundle,
): Promise<BlueBrickLayout> {
  const map = readMap(compiler, bytes);
  const mapper = new BlueBrickPartMapper(
    new MirrorPartResolver(compiler, mirror),
    new BricklinkPartsCrosswalk(bundle.bricklinkParts),
    new Set(bundle.colors),
    new Set(bundle.omrModels),
    bundle.aliases,
  );
  const mapping = await mapper.map(map);
  const track = blueBrickTrackPieces(bundle.track);
  const { targets, trackEntries, parts, sites } = sortedBricks(map, mapping, track);
  const relay = relayed(compiler, bytes, { targets, pieces: track.pieces, parts: [] });
  return {
    mapping,
    sites,
    track: relay.components.map((component) => ({
      pieces: component.pieces.map(({ brick, piece, placement, shiftStuds }) => ({
        brick,
        entry: entryOfTrackBrick(trackEntries, brick),
        catalogIndex: catalogIndexOf(track, piece),
        placement: pose16(decodeZeta16(placement.coefficients), placement.heading),
        shiftStuds,
      })),
      turnDegrees: component.turnDegrees,
      shiftStuds: component.shiftStuds,
    })),
    trackIssues: relay.issues,
    parts,
    notes: blueBrickNotes(map),
  };
}

export function blueBrickParts(
  compiler: BrickCompiler,
  bytes: Uint8Array,
  targets: ReadonlyArray<BlueBrickPartTarget>,
): BlueBrickPartPlacements {
  const relay = relayed(compiler, bytes, {
    targets: targets.map(({ brick }, part) => ({ kind: "part", ...brick, part })),
    pieces: [],
    parts: targets.map(({ plan }) => ({ plan })),
  });
  return {
    placements: relay.parts.map(({ brick, x, z, rot, shiftStuds }) => ({
      brick,
      x,
      z,
      rot,
      shiftStuds,
    })),
    issues: relay.issues,
  };
}
