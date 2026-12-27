import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import {
  ALONG_Z,
  at,
  catalog,
  clearOf,
  crossingEditSequences,
  crossingsOverStreet,
  crossingTracksOverStreet,
  onStudLattice,
  PLATE_LDU,
  PLATE_STUDS,
  railTop,
  RAISED_LDU,
  rampPart,
  randomRoad,
  randomTrack,
  road,
  SLEEPER_END,
  straightRunAcross,
  STUD,
  track,
  trackShapeOutline,
  withDegeneratePiecesOnItsBoundary,
} from "./level-crossings.test-support.ts";
import {
  LevelCrossings,
  levelCrossings,
  type CrossingTrack,
  type RampPart,
} from "./level-crossings.ts";
import { NO_STUD, type RoadPlacement } from "./road-joins.ts";
import { seeded } from "./random.test-support.ts";

const GATE_TIMEOUT_MS = 240_000;

type CrossingCounts = ReturnType<typeof crossingEditSequences>;

function inThread(index: number, count: number, signal: AbortSignal): Promise<CrossingCounts> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./level-crossings-thread.test-support.ts", import.meta.url),
      {
        workerData: { index, count },
        execArgv: ["--experimental-transform-types", "--no-warnings"],
      },
    );
    let result: CrossingCounts | undefined;
    const abort = () => {
      void worker.terminate();
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.once("message", (message: CrossingCounts) => {
      result = message;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      signal.removeEventListener("abort", abort);
      if (code === 0 && result !== undefined) resolve(result);
      else reject(new Error(`level-crossing test thread ${index} exited with code ${code}`));
    });
  });
}

async function allCrossingEditSequences(signal: AbortSignal): Promise<Record<string, number>> {
  const count = availableParallelism();
  const results = await Promise.allSettled(
    count === 1
      ? [Promise.resolve(crossingEditSequences(0, 1))]
      : Array.from({ length: count }, (_, index) => inThread(index, count, signal)),
  );
  const total: Record<string, number> = {};
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
    for (const [kind, value] of Object.entries(result.value)) {
      total[kind] = (total[kind] ?? 0) + value;
    }
  }
  return total;
}

function strip(centreX: number): RoadPlacement {
  const rows = PLATE_STUDS;
  const half = (rows * STUD) / 2;
  return {
    id: 0,
    x: centreX,
    z: 0,
    yLdu: 0,
    rot: 0,
    surface: {
      minX: -STUD / 2,
      minZ: -half,
      columns: 1,
      rows,
      topSixteenths: new Int32Array(rows),
      studSixteenths: new Int32Array(rows).fill(NO_STUD),
      road: new Uint8Array(rows).fill(1),
      occupied: new Uint8Array(rows).fill(1),
    },
  };
}

describe("levelCrossings", () => {
  it("finds the crossing where 9V straights cross a road, and offers ramps flush to the sleeper ends at the rail top", () => {
    const tracks = straightRunAcross();
    const parts = [rampPart("ldraw:4515")];
    const [crossing, ...others] = levelCrossings([road(20)], tracks, parts);
    expect(others).toEqual([]);
    if (!crossing) throw new Error("no crossing");
    expect(crossing.tracks).toEqual([0, 1, 2]);
    expect(crossing.candidates.length).toBeGreaterThan(0);
    for (const candidate of crossing.candidates) {
      const ramp = parts[0]?.facts;
      expect({
        flushSide: candidate.rect.minX === SLEEPER_END || candidate.rect.maxX === -SLEEPER_END,
        undersideOnRoad: candidate.y + (ramp?.undersideY ?? 0) === candidate.undersideLdu,
        reachesRailTop: ramp?.highEdgeLdu === railTop("ldraw:74746"),
        carriesRoad: candidate.roadwayCovered > 0,
        clearOfTrack: clearOf(candidate, parts, tracks),
        antiStudsOnLattice: candidate.antiStuds.every(onStudLattice),
      }).toEqual({
        flushSide: true,
        undersideOnRoad: true,
        reachesRailTop: true,
        carriesRoad: true,
        clearOfTrack: true,
        antiStudsOnLattice: true,
      });
    }
    const sides = new Set(crossing.candidates.map((c) => Math.sign(c.rect.minX + c.rect.maxX)));
    expect(sides).toEqual(new Set([-1, 1]));
  });

  it("offers ramps from whichever ramp part is in the bundle, here a 3297 instead of a 4515", () => {
    const tracks = straightRunAcross();
    const parts = [rampPart("ldraw:3297")];
    const [crossing] = levelCrossings([road(20)], tracks, parts);
    expect(crossing?.candidates.length).toBeGreaterThan(0);
    for (const candidate of crossing?.candidates ?? []) {
      expect(candidate.part).toBe("ldraw:3297");
      expect(candidate.rect.minX === SLEEPER_END || candidate.rect.maxX === -SLEEPER_END).toBe(
        true,
      );
      expect(clearOf(candidate, parts, tracks)).toBe(true);
    }
  });

  it("follows the roadway's own width: a narrower road crosses fewer studs and still takes flush ramps", () => {
    const tracks = straightRunAcross();
    const parts = [rampPart("ldraw:4515"), rampPart("ldraw:3297")];
    const [wide] = levelCrossings([road(20)], tracks, parts);
    const [narrow] = levelCrossings([road(12)], tracks, parts);
    if (!wide || !narrow) throw new Error("both roads should be crossed");
    expect(narrow.roadwayCells).toBeLessThan(wide.roadwayCells);
    expect(narrow.candidates.length).toBeGreaterThan(0);
    expect(Math.max(...narrow.candidates.map((c) => c.roadwayCovered))).toBeLessThan(
      Math.max(...wide.candidates.map((c) => c.roadwayCovered)) + 1,
    );
  });

  it("treats a curve over the road as a crossing, and offers no ramp that would cut into it", () => {
    const tracks = [
      track("ldraw:74747", at(-8, 0, ALONG_Z)),
      track("ldraw:74747", at(-8, 0, ALONG_Z + 8)),
    ];
    const parts = [rampPart("ldraw:4515"), rampPart("ldraw:3297")];
    const crossings = levelCrossings([road(20)], tracks, parts);
    expect(crossings.length).toBeGreaterThan(0);
    for (const crossing of crossings) {
      for (const candidate of crossing.candidates)
        expect(clearOf(candidate, parts, tracks)).toBe(true);
    }
  });

  it("counts a left- or right-hand switch laid across a user's own street as one crossing, not pieces of one", () => {
    expect({
      rightHand: crossingTracksOverStreet("ldraw:75541-f1", at(8, -10, 6)),
      leftHand: crossingTracksOverStreet("ldraw:75542-f1", at(0, -12, ALONG_Z)),
    }).toEqual({ rightHand: [[0]], leftHand: [[0]] });
  });

  it("crosses a user's own street the same way whether a track outline is clean or carries repeated points, spikes and needle rings on its own boundary, as older bundles do", () => {
    const placed: ReadonlyArray<readonly [string, Pose16]> = [
      ["ldraw:74747", at(-8, -8, ALONG_Z)],
      ["ldraw:75541-f1", at(8, -10, 6)],
    ];
    for (const [pieceId, pose] of placed) {
      const piece = catalog.pieces.find((entry) => entry.id === pieceId);
      if (!piece) throw new Error(`no catalog piece ${pieceId}`);
      const clean = crossingsOverStreet(trackShapeOutline(pieceId), pose, piece.system);
      expect(clean.length).toBeGreaterThan(0);
      expect(
        crossingsOverStreet(
          withDegeneratePiecesOnItsBoundary(trackShapeOutline(pieceId)),
          pose,
          piece.system,
        ),
      ).toEqual(clean);
    }
  });

  it("crosses a one-stud road strip where its own square lies under the track's ends and not a stud beyond them, whatever stands higher beside it in the same stud cell", () => {
    const parts = [rampPart("ldraw:4515")];
    const underSleeperEnds = levelCrossings([strip(SLEEPER_END)], straightRunAcross(), parts);
    const besideSleeperEnds = levelCrossings(
      [strip(SLEEPER_END + STUD)],
      straightRunAcross(),
      parts,
    );
    const besideARaisedSurface = levelCrossings(
      [strip(SLEEPER_END), { ...strip(SLEEPER_END + 15), id: 1, yLdu: 48 }],
      straightRunAcross(),
      parts,
    );
    expect(underSleeperEnds.length).toBeGreaterThan(0);
    expect(underSleeperEnds.every((crossing) => crossing.roadwayCells > 0)).toBe(true);
    expect(besideSleeperEnds).toEqual([]);
    expect(besideARaisedSurface).toEqual(underSleeperEnds);
  });

  it("splits a ground-level crossing from a raised one touching it, and offers the raised track every ramp it takes on its own that clears the other track", () => {
    const roads = [road(20), { ...road(20, RAISED_LDU), id: 1, x: PLATE_LDU }];
    const beside = (PLATE_LDU / 2 - SLEEPER_END) / STUD;
    const ground = straightRunAcross(beside);
    const raised = straightRunAcross(PLATE_STUDS - beside).map((piece) => ({
      ...piece,
      bedLdu: RAISED_LDU,
    }));
    const tracks = [...ground, ...raised];
    const parts = [rampPart("ldraw:4515")];
    const ownRamps = (own: ReadonlyArray<CrossingTrack>) =>
      levelCrossings(roads, own, parts)
        .flatMap((crossing) => crossing.candidates)
        .filter((candidate) => clearOf(candidate, parts, tracks));
    expect(ownRamps(raised).length).toBeGreaterThan(0);
    expect(
      levelCrossings(roads, tracks, parts).map(({ tracks: crossed, roads: under, candidates }) => ({
        crossed,
        under,
        candidates,
      })),
    ).toEqual([
      { crossed: [0, 1, 2], under: [0], candidates: ownRamps(ground) },
      { crossed: [3, 4, 5], under: [1], candidates: ownRamps(raised) },
    ]);
  });

  it("is no crossing where the road's surface stands above the track's bed", () => {
    expect(levelCrossings([road(20, 16)], straightRunAcross(), [rampPart("ldraw:4515")])).toEqual(
      [],
    );
  });
});

describe("level crossings kept up to date across edits", () => {
  it(
    "finds, after every edit of 60 generated sequences, exactly the crossings in exactly the order a full levelCrossings finds, as roads and tracks come, go, repeat and change order across three sites far apart, over raised and ground beds, and with roads that share an id",
    async ({ signal }) => {
      const seen = await allCrossingEditSequences(signal);
      expect(Object.entries(seen).filter(([, count]) => count === 0)).toEqual([]);
    },
    GATE_TIMEOUT_MS,
  );

  it("merges a crossing with a new track whose covered cells only share an edge with its cells, on a road whose stud cells sit half a stud off the track's edges, for track no ramp part fits", () => {
    const parts: ReadonlyArray<RampPart> = [];
    const roads = [{ ...road(20), x: STUD / 2 }];
    const crossing = straightRunAcross();
    const beside = track("ldraw:74746", at(9, 0, ALONG_Z));
    expect(beside.outline.bounds.minX).toBeGreaterThan(SLEEPER_END + STUD / 2);
    const gate = new LevelCrossings(parts);
    expect(gate.crossings(roads, crossing)).toHaveLength(1);
    const merged = gate.crossings(roads, [...crossing, beside]);
    expect(merged).toEqual(levelCrossings(roads, [...crossing, beside], parts));
    expect(merged.map((c) => c.tracks)).toEqual([[0, 1, 2, 3]]);
  });

  it("drops the ramps a new track beyond the road's edge would cut into, though the track meets no road", () => {
    const parts = [rampPart("ldraw:4515"), rampPart("ldraw:3297")];
    const roads = [road(20)];
    const crossing = [-24, -8, 8].map((z) => track("ldraw:74746", at(10, z, ALONG_Z)));
    const beyond = track("ldraw:74746", at(21, 0, ALONG_Z));
    expect(beyond.outline.bounds.minX).toBeGreaterThan(PLATE_LDU / 2 + STUD / 2);
    const gate = new LevelCrossings(parts);
    const alone = gate.crossings(roads, crossing);
    const withBeyond = gate.crossings(roads, [...crossing, beyond]);
    expect(withBeyond).toEqual(levelCrossings(roads, [...crossing, beyond], parts));
    expect(withBeyond.map((c) => c.candidates.length)).not.toEqual(
      alone.map((c) => c.candidates.length),
    );
  });

  it("reads road ids only as labels: crossings over roads whose ids rise with gaps are the crossings over the same roads numbered 0, 1, 2…, renumbered", () => {
    const random = seeded(0x1d);
    const parts = [rampPart("ldraw:4515")];
    for (let layout = 0; layout < 40; layout++) {
      const dense = Array.from({ length: 2 + Math.floor(random() * 3) }, (_, id) =>
        randomRoad(random, id),
      );
      const tracks = [...straightRunAcross(), randomTrack(random), randomTrack(random)];
      let next = 0;
      const sparseIds = dense.map(() => (next += 1 + Math.floor(random() * 7)));
      const sparse = dense.map((r, rank) => ({ ...r, id: sparseIds[rank] ?? 0 }));
      const rankOf = new Map(sparseIds.map((id, rank) => [id, rank]));
      expect(
        levelCrossings(sparse, tracks, parts).map((c) => ({
          ...c,
          roads: c.roads.map((id) => rankOf.get(id)),
        })),
      ).toEqual(levelCrossings(dense, tracks, parts));
    }
  });
});
