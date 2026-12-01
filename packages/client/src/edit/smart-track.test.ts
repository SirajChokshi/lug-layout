import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type PartBundle,
} from "@brr/catalog";
import { NO_END, crossingOf } from "@brr/domain";
import { STUD_LDU, planeHypot, pose16, posesJoin16, zeta16, type Pose16 } from "@brr/math";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  heldPieces,
  latticeFrame,
  modelTrackEnds,
  type TrackInstances,
} from "../connect/model-track-ends.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import {
  CORPUS_LAYOUTS,
  CORPUS_STROKES,
  drawCorpusStroke,
  type StudPoint,
} from "./stroke-corpus.test-support.ts";
import { TrackDrawing } from "./track-drawing.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const SMART_OFF_GOLDEN = new URL(
  "../../../test-fixtures/track-drawing/smart-off-strokes.json",
  import.meta.url,
);
const USERS_YARD = new URL("../../../import/test-data/my-twin-line-yard.ldr", import.meta.url);
const STRAIGHT = "ldraw:74746";
const LINE_STRAIGHTS = 8;
const PROPERTY_STROKES = 64;
const PROPERTY_SEED = 0x51de_c0de;
const FIELD_STUDS = 200;
const POINT_SPACING_STUDS = 1;
const TIMEOUT_MS = 300_000;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

let bundle: PartBundle;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
});

function studPose(xStuds: number, zStuds: number, heading: number): Pose16 {
  return pose16(zeta16([BigInt(xStuds), 0n, 0n, 0n, BigInt(zStuds), 0n, 0n, 0n]), heading);
}

function pieceIndex(id: string): number {
  const index = bundle.trackCatalog.pieces.findIndex((piece) => piece.id === id);
  if (index < 0) throw new Error(`${id} is not in the track catalog`);
  return index;
}

function drawing(smart: boolean): TrackDrawing {
  const made = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle));
  made.setSmart(smart);
  return made;
}

function layLine(layout: TrackDrawing, start: StudPoint, heading: number, count: number): void {
  const straight = pieceIndex(STRAIGHT);
  const along = heading === 0 ? [1, 0] : [0, 1];
  for (let i = 0; i < count; i++) {
    const pose = studPose(
      start[0] + (along[0] ?? 0) * 16 * i,
      start[1] + (along[1] ?? 0) * 16 * i,
      heading,
    );
    layout.applyTrack(layout.arrangementChange(layout.arrangementOfPiece(straight), pose, 0));
  }
}

function linePoints(from: StudPoint, to: StudPoint): StudPoint[] {
  const length = planeHypot(to[0] - from[0], to[1] - from[1]);
  const steps = Math.max(1, Math.ceil(length / POINT_SPACING_STUDS));
  return Array.from({ length: steps + 1 }, (_v, i): StudPoint => {
    const t = i / steps;
    return [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1])];
  });
}

function polyline(points: ReadonlyArray<StudPoint>): StudPoint[] {
  return points.flatMap((point, i) => {
    const previous = points[i - 1];
    return previous ? linePoints(previous, point).slice(1) : [point];
  });
}

function stroke(layout: TrackDrawing, points: ReadonlyArray<StudPoint>) {
  const [first, ...rest] = points;
  if (!first) throw new Error("a stroke has at least one point");
  const before = layout.pieceCount;
  layout.beginDrag(
    first[0] * STUD_LDU,
    first[1] * STUD_LDU,
    Math.round(first[0]) * STUD_LDU,
    Math.round(first[1]) * STUD_LDU,
  );
  for (const [x, z] of rest) layout.moveDrag(x * STUD_LDU, z * STUD_LDU);
  const view = layout.dragView();
  const outcome = layout.endDrag();
  layout.applyTrack(outcome.change);
  const laid = outcome.change.lay.map((at) => bundle.trackCatalog.pieces[at.piece]?.id ?? "");
  return { view, outcome, laid, before };
}

function isCrossing(id: string): boolean {
  const piece = bundle.trackCatalog.pieces.find((candidate) => candidate.id === id);
  if (!piece) return false;
  return crossingOf({ id, connectors: piece.connectors.map((c) => c.pose) }, piece.routes) !== null;
}

function endsJoinedOrOpen(
  layout: TrackDrawing,
  pieces: ReadonlyArray<number>,
): ReadonlyArray<string> {
  const { layout: combined, graph } = layout.playTrack();
  const open = layout.endPoses();
  const faults: string[] = [];
  for (const piece of pieces) {
    const last = graph.endStart[piece + 1] ?? 0;
    for (let end = graph.endStart[piece] ?? 0; end < last; end++) {
      const pose = combined.connectorPose(piece, graph.endConnector[end] ?? 0);
      const partner = graph.endPartner[end] ?? NO_END;
      if (partner !== NO_END) {
        const other = combined.connectorPose(
          graph.endPlacement[partner] ?? 0,
          graph.endConnector[partner] ?? 0,
        );
        if (!posesJoin16(pose, other)) faults.push(`piece ${piece} end ${end} joins inexactly`);
        continue;
      }
      if (!open.some((candidate) => posesJoin16(pose, candidate) || samePose(pose, candidate))) {
        faults.push(`piece ${piece} end ${end} is neither joined nor reported open`);
      }
    }
  }
  if (layout.coincidentEndIssues() > 0) faults.push("coincident ends left unjoined");
  return faults;
}

function samePose(a: Pose16, b: Pose16): boolean {
  return a.heading === b.heading && a.position.every((c, k) => c === b.position[k]);
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function usersYardInstances(text: string): TrackInstances {
  const partIndex: number[] = [];
  const matrices: number[] = [];
  for (const line of text.split("\n")) {
    const fields = line.trim().split(/\s+/u);
    if (fields[0] !== "1" || fields.length !== 15) continue;
    const [x, y, z, a, b, c, d, e, f, g, h, i] = fields.slice(2, 14).map(Number);
    const part = bundle.parts.findIndex(
      (candidate) => candidate.id === `ldraw:${fields[14]?.replace(/\.dat$/u, "")}`,
    );
    if (part < 0) throw new Error(`${fields[14]} is not a bundle part`);
    partIndex.push(part);
    matrices.push(
      a ?? 0,
      -(b ?? 0),
      -(c ?? 0),
      x ?? 0,
      -(d ?? 0),
      e ?? 0,
      f ?? 0,
      -(y ?? 0) - (bundle.parts[part]?.boundsMin[1] ?? 0),
      -(g ?? 0),
      h ?? 0,
      i ?? 0,
      -(z ?? 0),
    );
  }
  return { count: partIndex.length, partIndex, matrices: Float64Array.from(matrices) };
}

async function usersYardLaid(layout: TrackDrawing): Promise<number> {
  const instances = usersYardInstances(await readFile(USERS_YARD, "utf8"));
  const track = modelTrackEnds(instances, bundle.parts, bundle.trackCatalog);
  const frame = latticeFrame(0, 0, 0);
  if (!frame) throw new Error("the origin is a lattice frame");
  const pieces = heldPieces(track, frame, 0);
  for (const piece of pieces) {
    layout.applyTrack(
      layout.arrangementChange(layout.arrangementOfPiece(piece.catalogIndex), piece.placement, 0),
    );
  }
  return pieces.length;
}

it(
  "lays the catalog crossing where a stroke from open ground crosses a laid run, in place of the one straight it fits exactly, and joins every end exactly or leaves it open",
  async () => {
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    const crossed = stroke(
      layout,
      polyline([
        [64.4, -44],
        [65.1, 0],
        [63.6, 44],
      ]),
    );
    const laidPieces = Array.from({ length: layout.pieceCount }, (_v, p) => p);

    expect(crossed.view).toMatchObject({ replaces: 1, noFit: false, blocked: null });
    expect(
      crossed.outcome.change.lift.map((at) => bundle.trackCatalog.pieces[at.piece]?.id),
    ).toEqual([STRAIGHT]);
    expect(crossed.laid.filter(isCrossing)).toEqual(["ldraw:32087"]);
    expect(crossed.laid.length).toBeGreaterThan(4);
    expect(endsJoinedOrOpen(layout, laidPieces)).toEqual([]);
    expect(layout.openEnds()).toHaveLength(4);
    expect(layout.joinedPairs()).toBe(layout.pieceCount - 1);
  },
  TIMEOUT_MS,
);

it(
  "crosses both lines of a double track a straight apart, and stops short saying no part fits where the second line is out of step",
  async () => {
    const inStep = drawing(true);
    layLine(inStep, [0, 0], 0, LINE_STRAIGHTS);
    layLine(inStep, [0, 32], 0, LINE_STRAIGHTS);
    const both = stroke(
      inStep,
      polyline([
        [56, -40],
        [56.5, 16],
        [56, 72],
      ]),
    );
    const outOfStep = drawing(true);
    layLine(outOfStep, [0, 0], 0, LINE_STRAIGHTS);
    layLine(outOfStep, [0, 24], 0, LINE_STRAIGHTS);
    const first = stroke(
      outOfStep,
      polyline([
        [56, -40],
        [56, 64],
      ]),
    );

    expect(both.laid.filter(isCrossing)).toHaveLength(2);
    expect(both.outcome.change.lift).toHaveLength(2);
    expect(both.view).toMatchObject({ noFit: false, blocked: null });
    expect(
      endsJoinedOrOpen(
        inStep,
        Array.from({ length: inStep.pieceCount }, (_v, p) => p),
      ),
    ).toEqual([]);
    expect(first.laid.filter(isCrossing)).toHaveLength(1);
    expect(first.view).toMatchObject({ noFit: true, blocked: { kind: "track" } });
    expect(first.outcome).toMatchObject({ noFit: true, blocked: { kind: "track" } });
    expect(
      endsJoinedOrOpen(
        outOfStep,
        Array.from({ length: outOfStep.pieceCount }, (_v, p) => p),
      ),
    ).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "from an open end no exact run reaches a crossing three studs out of line, so the run stops short before the laid track, lifts nothing and says no part fits",
  async () => {
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    layLine(layout, [67, -48], 4, 1);
    const across = stroke(
      layout,
      polyline([
        [67, -32],
        [67, 48],
      ]),
    );

    expect(across.view).toMatchObject({ fromOpenEnd: true, noFit: true, replaces: 0 });
    expect(across.outcome.change.lift).toEqual([]);
    expect(across.laid.filter(isCrossing)).toEqual([]);
    expect(across.outcome.noFit).toBe(true);
  },
  TIMEOUT_MS,
);

it(
  "never lifts a laid piece it may not, so the run stops short as with smart track off",
  async () => {
    const layout = drawing(true);
    layLine(layout, [0, 0], 0, LINE_STRAIGHTS);
    const points = polyline([
      [64, -44],
      [64, 44],
    ]);
    const [first, ...rest] = points;
    if (!first) throw new Error("the stroke has points");
    layout.beginDrag(
      first[0] * STUD_LDU,
      first[1] * STUD_LDU,
      first[0] * STUD_LDU,
      first[1] * STUD_LDU,
      {
        canLift: () => false,
        thirdParty: false,
      },
    );
    for (const [x, z] of rest) layout.moveDrag(x * STUD_LDU, z * STUD_LDU);
    const view = layout.dragView();
    const outcome = layout.endDrag();

    expect(view).toMatchObject({ noFit: false, replaces: 0, blocked: { kind: "track" } });
    expect(outcome.change.lift).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "crosses a user's own track layout read from their .ldr and laid as track, and every piece it lays is joined exactly or open",
  async () => {
    const layout = drawing(true);
    const yard = await usersYardLaid(layout);
    const crossed = stroke(
      layout,
      polyline([
        [40, 24],
        [40.6, -8],
        [40, -56],
      ]),
    );

    expect(yard).toBe(20);
    expect(crossed.laid.filter(isCrossing)).toHaveLength(2);
    expect(crossed.outcome.change.lift).toHaveLength(2);
    expect(
      endsJoinedOrOpen(
        layout,
        Array.from({ length: layout.pieceCount }, (_v, p) => p),
      ),
    ).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "every piece a smart stroke lays, over generated lines, an oval and a user's own layout, has each end joined exactly or reported open",
  async () => {
    const random = seeded(PROPERTY_SEED);
    const coordinate = (): number => Math.round((random() * 2 - 0.5) * FIELD_STUDS) / 2;
    let crossings = 0;
    let strokes = 0;
    const faults: string[] = [];
    const layouts = [
      ...CORPUS_LAYOUTS.map((corpus) => (layout: TrackDrawing) => {
        corpus.lay(layout, bundle);
        return Promise.resolve();
      }),
      async (layout: TrackDrawing) => {
        await usersYardLaid(layout);
      },
    ];
    for (let i = 0; i < PROPERTY_STROKES; i++) {
      const layout = drawing(true);
      await layouts[i % layouts.length]?.(layout);
      const corners = Array.from({ length: 2 + Math.floor(random() * 3) }, (): StudPoint => [
        coordinate(),
        coordinate(),
      ]);
      const { outcome, laid, before } = stroke(layout, polyline(corners));
      strokes++;
      crossings += laid.filter(isCrossing).length;
      const first = before - outcome.change.lift.length;
      const touched = Array.from({ length: layout.pieceCount }, (_v, p) => p).filter(
        (p) => p >= first,
      );
      for (const fault of endsJoinedOrOpen(layout, touched)) faults.push(`stroke ${i}: ${fault}`);
    }

    expect(strokes).toBe(PROPERTY_STROKES);
    expect(crossings).toBeGreaterThan(0);
    expect(faults).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "draws every corpus stroke exactly as main did while smart track is off, after it was on",
  async () => {
    const golden: unknown = JSON.parse(await readFile(SMART_OFF_GOLDEN, "utf8"));
    const observed = CORPUS_STROKES.map((corpus) => {
      const layout = drawing(true);
      const lay = CORPUS_LAYOUTS.find((candidate) => candidate.name === corpus.layout);
      if (!lay) throw new Error(`no corpus layout ${corpus.layout}`);
      lay.lay(layout, bundle);
      layout.setSmart(false);
      return drawCorpusStroke(layout, corpus.points);
    });
    const smart = CORPUS_STROKES.map((corpus) => {
      const layout = drawing(true);
      CORPUS_LAYOUTS.find((candidate) => candidate.name === corpus.layout)?.lay(layout, bundle);
      return drawCorpusStroke(layout, corpus.points);
    });

    expect(JSON.parse(JSON.stringify(observed))).toEqual(golden);
    expect(JSON.parse(JSON.stringify(smart))).not.toEqual(golden);
  },
  TIMEOUT_MS,
);
