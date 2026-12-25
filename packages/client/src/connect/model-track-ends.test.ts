import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type PartBundle,
} from "@brr/catalog";
import { LayerTable, MateReport, ModelConnectors, NO_INSTANCE } from "@brr/domain";
import {
  CERTIFIED_RESIDUAL_LIMIT_LDU,
  STUD_LDU,
  addZeta16,
  attachPose16,
  composePose16,
  pose16,
  pose16Equals,
  zeta16,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { installTestLayoutKernel } from "../layout/layout-module.test-support.ts";
import { carrierAtOrigin } from "../edit/track-carrier.test-support.ts";
import { TrackDrawing } from "../edit/track-drawing.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { CONNECTION_SOLVER, SNAP_MATING } from "../tokens.ts";
import { TRACK_FAMILY } from "./finders.ts";
import {
  heldRuns,
  latticeFrame,
  modelTrackEnds,
  placedCatalogSubParts,
  withPlacedTrackParts,
  type ModelTrackEnds,
  type TrackInstances,
} from "./model-track-ends.ts";
import { catalogPieceOf, chainedPoses, instancesAt } from "./track-instances.test-support.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

const kernel = await layoutKernelForTests();
const onKernel = () => kernel;

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const FLOAT_LDU = 1e-6;
const OFF_FIELD_RADIANS = (0.1 * Math.PI) / 180;
const PRINTED_DECIMALS = 3;
const RESIDUAL_LIMIT_STUDS = CERTIFIED_RESIDUAL_LIMIT_LDU / STUD_LDU;
const INSIDE_THE_JOIN_LOOKUP_LDU = 0.0009;
const OUTSIDE_THE_JOIN_LOOKUP_LDU = 0.003;
const AGAINST_IT_LDU = -0.0002;
const OFF_THE_FIELD_LDU = { x: 0.0003, z: -0.0002 };
const CIRCLE_CURVES = 16;
const QUARTER_TURN_CURVES = CIRCLE_CURVES / 4;
const TURNED_A_STEP = 1;
const CURVE_PART = "ldraw:74747";
const STRAIGHT_PART = "ldraw:74746";
const RENUMBERED_STRAIGHT_PART = "ldraw:2865";
const NEAREST_ELEMENT_TO_A_STUD_POINT = zeta16([-21n, -20n, 59n, -20n, -21n, 10n, 0n, -10n]);
const STUD_POINT = zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
const TWENTY_STUDS_OUT = zeta16([20n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
const PLAN_TRANSLATION_ENTRIES = [3, 11];
const SINE_ENTRIES = [2, 8];

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

const container = new Container();
let bundle: PartBundle;

function laid(partIds: ReadonlyArray<string>, start = pose16(STUD_POINT, 0)): TrackDrawing {
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), onKernel);
  for (const [partId, placement] of chain(start, partIds)) {
    drawing.applyTrack(
      drawing.arrangementChange(
        drawing.arrangementOfPiece(bundle.trackCatalog.pieces.indexOf(catalogPiece(partId))),
        placement,
        0,
      ),
    );
  }
  return drawing;
}

function asModel(drawing: TrackDrawing): TrackInstances {
  const partIndex: number[] = [];
  const matrices: number[] = [];
  const keys = Array.from(
    { length: drawing.pieceCount },
    (_, p) => drawing.footprintAt(p).key.chunkKey,
  );
  for (const key of new Set(keys)) {
    const chunk = drawing.chunkInstances(key, LayerTable.base);
    if (!chunk) continue;
    for (let i = 0; i < chunk.count; i++) {
      const m = Array.from(
        chunk.matrices.subarray(i * INSTANCE_MATRIX_FLOATS, (i + 1) * INSTANCE_MATRIX_FLOATS),
      );
      m[3] = (m[3] ?? 0) + chunk.originX;
      m[11] = (m[11] ?? 0) + chunk.originZ;
      partIndex.push(chunk.partIndex[i] ?? 0);
      matrices.push(...m);
    }
  }
  return { count: partIndex.length, partIndex, matrices: Float64Array.from(matrices) };
}

function cornerRun(): TrackDrawing {
  return laid([
    STRAIGHT_PART,
    STRAIGHT_PART,
    ...Array.from({ length: QUARTER_TURN_CURVES }, () => CURVE_PART),
    STRAIGHT_PART,
    STRAIGHT_PART,
  ]);
}

function catalogPiece(partId: string): PartBundle["trackCatalog"]["pieces"][number] {
  return catalogPieceOf(bundle, partId);
}

function writtenAt(pieces: ReadonlyArray<readonly [string, Pose16]>): TrackInstances {
  return instancesAt(bundle, pieces);
}

function chain(start: Pose16, partIds: ReadonlyArray<string>): Array<readonly [string, Pose16]> {
  return chainedPoses(bundle, start, partIds);
}

function partIndexOf(partId: string): number {
  const index = bundle.parts.findIndex((part) => part.id === partId);
  if (index < 0) throw new Error(`${partId} is not in the bundle`);
  return index;
}

function underAnotherNumber(instances: TrackInstances, from: string, to: string): TrackInstances {
  const written = partIndexOf(from);
  const renumbered = partIndexOf(to);
  return {
    ...instances,
    partIndex: Array.from(instances.partIndex, (part) => (part === written ? renumbered : part)),
  };
}

function printed(instances: TrackInstances): TrackInstances {
  return {
    ...instances,
    matrices: instances.matrices.map((entry) => Number(entry.toFixed(PRINTED_DECIMALS))),
  };
}

function turnedCircle(): Array<readonly [string, Pose16]> {
  return chain(
    pose16(STUD_POINT, TURNED_A_STEP),
    Array.from({ length: CIRCLE_CURVES }, () => CURVE_PART),
  );
}

function inRunFrames(ends: ModelTrackEnds): TrackDrawing {
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), onKernel);
  const identity = latticeFrame(0, 0, 0);
  if (!identity) throw new Error("the origin is not a lattice frame");
  const held = heldRuns(ends, identity, 0, 1);
  drawing.syncHeld(held, [carrierAtOrigin(held.length)]);
  return drawing;
}

function turnedAboutItsOrigin(matrices: Float64Array, instance: number, radians: number): void {
  const o = instance * INSTANCE_MATRIX_FLOATS;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  for (const column of [0, 2]) {
    const x = matrices[o + column] ?? 0;
    const z = matrices[o + 8 + column] ?? 0;
    matrices[o + column] = cos * x - sin * z;
    matrices[o + 8 + column] = sin * x + cos * z;
  }
}

function sortedEnds(
  ends: ReadonlyArray<{ xLdu: number; zLdu: number; heading: number }>,
): number[][] {
  return ends
    .map((e) => [e.heading, e.xLdu, e.zLdu])
    .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0));
}

beforeAll(async () => {
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  await installTestLayoutKernel(container);
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  const catalogOnly = await loader.load("standard", () => false);
  const trackParts = new Set([
    ...catalogOnly.trackCatalog.pieces.map((piece) => piece.part),
    RENUMBERED_STRAIGHT_PART,
  ]);
  bundle = await loader.load("standard", (part) => trackParts.has(part.id));
});

describe("modelTrackEnds", () => {
  it("recovers exactly the open ends of straight track saved into a model", () => {
    const drawing = laid([STRAIGHT_PART, STRAIGHT_PART, STRAIGHT_PART, STRAIGHT_PART]);
    const ends = modelTrackEnds(kernel, asModel(drawing), bundle.parts, bundle.trackCatalog);
    expect(ends.uncertified).toEqual([]);
    const recovered = ends.openEnds.map((end) => {
      const studs = zeta16ToStuds(end.pose.position);
      return { xLdu: studs.x * STUD_LDU, zLdu: studs.z * STUD_LDU, heading: end.pose.heading };
    });
    const expected = sortedEnds(drawing.openEnds());
    const actual = sortedEnds(recovered);
    expect(actual.length).toBe(expected.length);
    actual.forEach((end, i) => {
      expect(end[0]).toBe(expected[i]?.[0]);
      expect(Math.abs((end[1] ?? 0) - (expected[i]?.[1] ?? 0))).toBeLessThan(FLOAT_LDU);
      expect(Math.abs((end[2] ?? 0) - (expected[i]?.[2] ?? 0))).toBeLessThan(FLOAT_LDU);
    });
  });

  it("recovers exactly the open ends of a run that turns a corner through curves", () => {
    const drawing = cornerRun();
    const ends = modelTrackEnds(kernel, asModel(drawing), bundle.parts, bundle.trackCatalog);
    expect(ends.uncertified).toEqual([]);
    expect(ends.pieces).toHaveLength(drawing.pieceCount);
    const recovered = sortedEnds(
      ends.openEnds.map((end) => {
        const studs = zeta16ToStuds(end.pose.position);
        return { xLdu: studs.x * STUD_LDU, zLdu: studs.z * STUD_LDU, heading: end.pose.heading };
      }),
    );
    const expected = sortedEnds(drawing.openEnds());
    expect(recovered.length).toBe(expected.length);
    recovered.forEach((end, i) => {
      expect(end[0]).toBe(expected[i]?.[0]);
      expect(Math.abs((end[1] ?? 0) - (expected[i]?.[1] ?? 0))).toBeLessThan(FLOAT_LDU);
      expect(Math.abs((end[2] ?? 0) - (expected[i]?.[2] ?? 0))).toBeLessThan(FLOAT_LDU);
    });
  });

  it("identifies a run written with every matrix entry rounded to three decimals exactly as at full precision", () => {
    const instances = asModel(cornerRun());
    const exact = modelTrackEnds(kernel, instances, bundle.parts, bundle.trackCatalog);
    const ends = modelTrackEnds(kernel, printed(instances), bundle.parts, bundle.trackCatalog);
    expect(ends.uncertified).toEqual([]);
    expect(ends.pieces).toHaveLength(exact.pieces.length);
    ends.pieces.forEach((piece, i) => {
      const twin = exact.pieces[i];
      expect(twin && pose16Equals(piece.placement, twin.placement)).toBe(true);
    });
  });

  it("identifies straights a model places as 2865, which LDraw moved to 74746, exactly as 74746 joined to the curves beside them, and reports one turned off the field as an unidentified straight", () => {
    const own = asModel(cornerRun());
    const old = underAnotherNumber(own, STRAIGHT_PART, RENUMBERED_STRAIGHT_PART);
    const expected = modelTrackEnds(kernel, own, bundle.parts, bundle.trackCatalog);
    const ends = modelTrackEnds(
      kernel,
      withPlacedTrackParts(old, bundle.parts, placedCatalogSubParts(bundle.trackCatalog)),
      bundle.parts,
      bundle.trackCatalog,
    );
    expect(ends.uncertified).toEqual([]);
    expect(ends.pieces).toEqual(expected.pieces);
    expect(ends.openEnds).toEqual(expected.openEnds);

    const straight = Array.from(old.partIndex).indexOf(partIndexOf(RENUMBERED_STRAIGHT_PART));
    const matrices = Float64Array.from(old.matrices);
    turnedAboutItsOrigin(matrices, straight, OFF_FIELD_RADIANS);
    const turned = modelTrackEnds(
      kernel,
      withPlacedTrackParts(
        { ...old, matrices },
        bundle.parts,
        placedCatalogSubParts(bundle.trackCatalog),
      ),
      bundle.parts,
      bundle.trackCatalog,
    );
    expect(turned.uncertified).toEqual([{ partId: STRAIGHT_PART, reason: "overLimit" }]);
    expect(turned.unidentified).toEqual([
      { catalogIndex: bundle.trackCatalog.pieces.indexOf(catalogPiece(STRAIGHT_PART)), count: 1 },
    ]);
  });

  it("a library part whose geometry places a catalog piece at identity reads as exactly one of that piece", () => {
    const own = asModel(cornerRun());
    const old = underAnotherNumber(own, STRAIGHT_PART, RENUMBERED_STRAIGHT_PART);
    const placesTrack = (bundle.trackCatalog.placedBy ?? []).map(({ part }) => part);
    const expected = modelTrackEnds(kernel, own, bundle.parts, bundle.trackCatalog);
    const placed = withPlacedTrackParts(
      old,
      bundle.parts,
      placedCatalogSubParts(bundle.trackCatalog),
    );
    const ends = modelTrackEnds(kernel, placed, bundle.parts, bundle.trackCatalog);
    expect(placesTrack).toContain(RENUMBERED_STRAIGHT_PART);
    expect({ uncertified: ends.uncertified, pieces: ends.pieces, openEnds: ends.openEnds }).toEqual(
      {
        uncertified: [],
        pieces: expected.pieces,
        openEnds: expected.openEnds,
      },
    );
  });

  it("reports a curve turned 0.1° off the field and joins nothing to it", () => {
    const instances = asModel(cornerRun());
    const curve = Array.from(instances.partIndex).findIndex(
      (part) => bundle.parts[part]?.id === CURVE_PART,
    );
    const exact = modelTrackEnds(kernel, instances, bundle.parts, bundle.trackCatalog);
    const matrices = Float64Array.from(instances.matrices);
    turnedAboutItsOrigin(matrices, curve, OFF_FIELD_RADIANS);
    const turned = modelTrackEnds(
      kernel,
      { ...instances, matrices },
      bundle.parts,
      bundle.trackCatalog,
    );
    expect(turned.uncertified).toEqual([{ partId: CURVE_PART, reason: "overLimit" }]);
    expect(turned.pieces).toHaveLength(exact.pieces.length - 1);
    expect(turned.openEnds).toHaveLength(exact.openEnds.length + 2);
  });

  it("never seats a straight on the stud lattice when a neighbour's own anchor puts it at the field element 3.59e-5 LDU away", () => {
    const run = [STRAIGHT_PART, CURVE_PART, CURVE_PART, CURVE_PART];
    const seated = modelTrackEnds(
      kernel,
      writtenAt(chain(pose16(STUD_POINT, 0), run)),
      bundle.parts,
      bundle.trackCatalog,
    );
    const nudged = modelTrackEnds(
      kernel,
      writtenAt(chain(pose16(addZeta16(STUD_POINT, NEAREST_ELEMENT_TO_A_STUD_POINT), 0), run)),
      bundle.parts,
      bundle.trackCatalog,
    );
    expect(seated.pieces).toHaveLength(run.length);
    expect(nudged.pieces).toEqual([]);
    expect(nudged.uncertified).toContainEqual({ partId: STRAIGHT_PART, reason: "contradiction" });
  });

  it("seats a straight written 0.0005 LDU off the stud lattice, which double precision puts a hair beyond the limit", () => {
    const [straight] = chain(pose16(TWENTY_STUDS_OUT, 0), [STRAIGHT_PART]);
    if (!straight) throw new Error("no piece laid");
    const exact = writtenAt([straight]);
    const offByTheLimit = {
      ...exact,
      matrices: exact.matrices.map((entry, k) =>
        PLAN_TRANSLATION_ENTRIES.includes(k % INSTANCE_MATRIX_FLOATS)
          ? entry + CERTIFIED_RESIDUAL_LIMIT_LDU
          : entry,
      ),
    };
    const ends = modelTrackEnds(kernel, offByTheLimit, bundle.parts, bundle.trackCatalog);
    expect(ends.uncertified).toEqual([]);
    expect(ends.pieces).toHaveLength(1);
    expect(pose16Equals(ends.pieces[0]?.placement ?? pose16(STUD_POINT, 1), straight[1])).toBe(
      true,
    );
  });

  it("certifies a curve whose sine entries are written 0.0005 off, which double precision puts a hair beyond the limit", () => {
    const run = chain(pose16(STUD_POINT, 0), [STRAIGHT_PART, CURVE_PART]);
    const exact = writtenAt(run);
    const curve = INSTANCE_MATRIX_FLOATS;
    const offByTheLimit = {
      ...exact,
      matrices: exact.matrices.map((entry, k) =>
        k >= curve && SINE_ENTRIES.includes(k - curve)
          ? entry + CERTIFIED_RESIDUAL_LIMIT_LDU
          : entry,
      ),
    };
    for (const k of SINE_ENTRIES) {
      const written = (offByTheLimit.matrices[curve + k] ?? 0) - (exact.matrices[curve + k] ?? 0);
      expect(written).toBeGreaterThan(CERTIFIED_RESIDUAL_LIMIT_LDU);
    }
    const ends = modelTrackEnds(kernel, offByTheLimit, bundle.parts, bundle.trackCatalog);
    expect(ends.uncertified).toEqual([]);
    expect(ends.pieces.map((piece) => piece.placement)).toEqual(
      run.map(([, placement]) => placement),
    );
  });

  it("leaves a lone piece off the stud lattice unanchored, since one window candidate alone could be a stray of rounded data", () => {
    const [lone] = chain(pose16(STUD_POINT, 1), [CURVE_PART]);
    if (!lone) throw new Error("no piece laid");
    const ends = modelTrackEnds(kernel, writtenAt([lone]), bundle.parts, bundle.trackCatalog);
    expect(ends.uncertified).toEqual([{ partId: CURVE_PART, reason: "noAnchor" }]);
  });

  it("identifies a 22.5°-turned circle written at three decimals in one run frame with its exact relative poses, in a window that holds its true origin", () => {
    const circle = turnedCircle();
    const ends = modelTrackEnds(
      kernel,
      printed(writtenAt(circle)),
      bundle.parts,
      bundle.trackCatalog,
    );
    expect(ends.pieces).toEqual([]);
    expect(ends.uncertified).toEqual([]);
    const [run] = ends.runs;
    if (!run) throw new Error("no run frame");
    const root = circle[0]?.[1];
    if (!root) throw new Error("no root piece");
    const truth = circle.map(([, pose]) => `${pose.heading}:${pose.position.join(",")}`).toSorted();
    const shifted = run.pieces
      .map((piece) => {
        const at = addZeta16(piece.placement.position, root.position);
        return `${piece.placement.heading}:${at.join(",")}`;
      })
      .toSorted();
    expect(shifted).toEqual(truth);
    const rootStuds = zeta16ToStuds(root.position);
    expect(Math.abs(run.originStuds.x - rootStuds.x)).toBeLessThanOrEqual(RESIDUAL_LIMIT_STUDS);
    expect(Math.abs(run.originStuds.z - rootStuds.z)).toBeLessThanOrEqual(RESIDUAL_LIMIT_STUDS);
    const { lowX, highX, lowZ, highZ } = run.originStuds;
    expect([
      lowX <= rootStuds.x,
      rootStuds.x <= highX,
      lowZ <= rootStuds.z,
      rootStuds.z <= highZ,
    ]).toEqual([true, true, true, true]);
    const drawing = inRunFrames(ends);
    expect([drawing.joinedPairs(), drawing.openEnds().length]).toEqual([CIRCLE_CURVES, 0]);
  });

  it("refuses a whole run frame when no one translation fits it, though a moved piece still joins, and splits it when a join breaks", () => {
    const moved = (shifts: ReadonlyArray<readonly [number, number]>): ModelTrackEnds => {
      const matrices = Float64Array.from(writtenAt(turnedCircle()).matrices);
      for (let i = 0; i < CIRCLE_CURVES; i++) {
        matrices[i * INSTANCE_MATRIX_FLOATS + 3] =
          (matrices[i * INSTANCE_MATRIX_FLOATS + 3] ?? 0) + OFF_THE_FIELD_LDU.x;
        matrices[i * INSTANCE_MATRIX_FLOATS + 11] =
          (matrices[i * INSTANCE_MATRIX_FLOATS + 11] ?? 0) + OFF_THE_FIELD_LDU.z;
      }
      for (const [piece, shiftLdu] of shifts) {
        const o = piece * INSTANCE_MATRIX_FLOATS + 3;
        matrices[o] = (matrices[o] ?? 0) + shiftLdu;
      }
      const instances = { ...writtenAt(turnedCircle()), matrices };
      return modelTrackEnds(kernel, instances, bundle.parts, bundle.trackCatalog);
    };
    expect(moved([]).runs.map((run) => run.pieces.length)).toEqual([CIRCLE_CURVES]);
    const inside = moved([
      [0, INSIDE_THE_JOIN_LOOKUP_LDU],
      [CIRCLE_CURVES / 2, AGAINST_IT_LDU],
    ]);
    expect(inside.runs).toEqual([]);
    expect(inside.uncertified.map((piece) => piece.reason)).toEqual(
      Array.from({ length: CIRCLE_CURVES }, () => "contradiction"),
    );
    const outside = moved([[0, OUTSIDE_THE_JOIN_LOOKUP_LDU]]);
    expect(outside.runs.map((run) => run.pieces.length)).toEqual([CIRCLE_CURVES - 1]);
    expect(outside.uncertified).toEqual([{ partId: CURVE_PART, reason: "noAnchor" }]);
    expect(inRunFrames(outside).openEnds()).toHaveLength(2);
  });

  it("refuses a whole run frame when one of its ends has two partners, as a duplicated piece gives", () => {
    const circle = turnedCircle();
    const duplicated = circle[0];
    if (!duplicated) throw new Error("no piece to duplicate");
    const ends = modelTrackEnds(
      kernel,
      printed(writtenAt([...circle, duplicated])),
      bundle.parts,
      bundle.trackCatalog,
    );
    expect(ends.runs).toEqual([]);
    expect(ends.uncertified.map((piece) => piece.reason)).toEqual(
      Array.from({ length: CIRCLE_CURVES + 1 }, () => "contradiction"),
    );
  });

  it("never joins a run frame's end to another run frame or to world track at the same exact pose", () => {
    const open = chain(pose16(STUD_POINT, TURNED_A_STEP), [CURVE_PART, CURVE_PART, CURVE_PART]);
    const ends = modelTrackEnds(
      kernel,
      printed(writtenAt(open)),
      bundle.parts,
      bundle.trackCatalog,
    );
    const [run] = ends.runs;
    const first = run?.pieces[0];
    if (!run || !first) throw new Error("no run frame");
    const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), onKernel);
    const identity = latticeFrame(0, 0, 0);
    if (!identity) throw new Error("the origin is not a lattice frame");
    const held = [...heldRuns(ends, identity, 0, 1), ...heldRuns(ends, identity, 0, 2)];
    drawing.syncHeld(held, [carrierAtOrigin(held.length)]);
    const internalJoins = 2 * (run.pieces.length - 1);
    expect(drawing.joinedPairs()).toBe(internalJoins);
    const straight = catalogPiece(STRAIGHT_PART);
    const runEnd = composePose16(
      first.placement,
      catalogPiece(CURVE_PART).connectors[0]?.pose ?? first.placement,
    );
    const exit = straight.connectors[1]?.pose;
    if (!exit) throw new Error("the straight has no exit");
    drawing.applyTrack(
      drawing.arrangementChange(
        drawing.arrangementOfPiece(bundle.trackCatalog.pieces.indexOf(straight)),
        attachPose16(exit, runEnd),
        0,
      ),
    );
    expect(drawing.joinedPairs()).toBe(internalJoins);
    expect(drawing.openEnds()).toHaveLength(2 * 2 + 2);
  });

  it("joins a model's track to another model's exactly where the laid run continues, and not a plate above it", () => {
    const mating = container.get(SNAP_MATING);
    const solver = container.get(CONNECTION_SOLVER);
    const twoStraights = [STRAIGHT_PART, STRAIGHT_PART];
    const [, , continued] = chain(pose16(STUD_POINT, 0), [...twoStraights, STRAIGHT_PART]);
    if (!continued) throw new Error("a chain of three straights has a third");
    const run = modelTrackEnds(
      kernel,
      asModel(laid(twoStraights)),
      bundle.parts,
      bundle.trackCatalog,
    );
    const next = modelTrackEnds(
      kernel,
      asModel(laid(twoStraights, continued[1])),
      bundle.parts,
      bundle.trackCatalog,
    );
    const none = { count: 0, partIndex: [], matrices: new Float64Array(0) };
    const RUN = 1;
    solver.insert(
      ModelConnectors.fromParts([], none, { kernel, shapes: mating.shapes }, run.openEnds),
      { x: 0, z: 0, yPlates: 0, rot: 0 },
      RUN,
    );
    const held = ModelConnectors.fromParts(
      [],
      none,
      { kernel, shapes: mating.shapes },
      next.openEnds,
    );
    const report = new MateReport();
    solver.evaluate(held, { x: 0, z: 0, yPlates: 0, rot: 0 }, report);
    expect({
      mate: [report.count, report.family[0], report.partner[0]],
      heldEndNamesItsPiece: (report.instance[0] ?? NO_INSTANCE) !== NO_INSTANCE,
      partnerEndNamesItsPiece: (report.partnerInstance[0] ?? NO_INSTANCE) !== NO_INSTANCE,
    }).toEqual({
      mate: [1, TRACK_FAMILY, RUN],
      heldEndNamesItsPiece: true,
      partnerEndNamesItsPiece: true,
    });
    solver.evaluate(held, { x: STUD_LDU, z: 0, yPlates: 0, rot: 0 }, report);
    expect(report.count).toBe(0);
    solver.evaluate(held, { x: 0, z: 0, yPlates: 1, rot: 0 }, report);
    expect(report.count).toBe(0);
  });
});
