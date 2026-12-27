import type { PartShapeAsset } from "@brr/catalog";
import {
  locatedLabel,
  type CrossingOwner,
  type PlanCrossing,
  type RoadPlacement,
} from "@brr/domain";
import { isRot90, PLATE_LDU } from "@brr/math";
import { OUTLINE_UNITS_PER_LDU, type LevelCrossingFacts } from "@brr/schema/bundle";
import type { IPlanService } from "../plan/plan-service.ts";
import type { PlacedModel } from "./placed-chunks.ts";
import { runJudge } from "./run-frame-judge.ts";
import type { PlacedTrackPiece } from "./track-drawing.ts";

export interface CrossingCheckInput {
  readonly facts: LevelCrossingFacts;
  readonly parts: ReadonlyArray<PartShapeAsset>;
  readonly roads: ReadonlyArray<RoadPlacement>;
  readonly pieces: ReadonlyArray<PlacedTrackPiece>;
  readonly models: ReadonlyArray<PlacedModel>;
  readonly modelsVersion: number;
}

export interface MissingCrossingPiece {
  readonly kind: "ramp" | "noRamp";
  readonly part: string | null;
  readonly x: number;
  readonly z: number;
  readonly riseX: number;
  readonly riseZ: number;
}

export interface CrossingCheckResult {
  readonly tracks: ReadonlyArray<number>;
  readonly x: number;
  readonly z: number;
  readonly placed: number;
  readonly missing: ReadonlyArray<MissingCrossingPiece>;
}

export function encodeCrossingCheck(input: CrossingCheckInput): Float64Array {
  const { facts, parts, roads, pieces, models } = input;
  const out: number[] = [];
  const rampIndex = new Map(facts.ramps.map((ramp, i) => [ramp.part, i]));
  const railTops = new Map(facts.systems.map((system) => [system.system, system.railTopLdu]));

  out.push(facts.ramps.length);
  for (const ramp of facts.ramps) {
    const outline = parts.find((part) => part.id === ramp.part)?.outline ?? [];
    out.push(
      ramp.undersideY,
      ramp.highEdgeLdu,
      ramp.rise.axis === "x" ? 0 : 1,
      ramp.rise.toward,
      ramp.footprint.minX,
      ramp.footprint.minZ,
      ramp.footprint.maxX,
      ramp.footprint.maxZ,
      ramp.antiStuds.length,
    );
    for (const [x, z] of ramp.antiStuds) out.push(x, z);
    out.push(outline.length);
    for (const ring of outline) {
      out.push(ring.length);
      for (const [x, z] of ring) out.push(x / OUTLINE_UNITS_PER_LDU, z / OUTLINE_UNITS_PER_LDU);
    }
  }

  out.push(pieces.length);
  for (const piece of pieces) {
    const top = railTops.get(piece.system);
    out.push(piece.bedLdu, top === undefined ? 0 : 1, top ?? 0);
    const rings = piece.outline.lduRings();
    out.push(rings.length);
    for (const ring of rings) {
      out.push(ring.length);
      for (const [x, z] of ring) out.push(x, z);
    }
  }

  out.push(roads.length);
  for (const road of roads) {
    const s = road.surface;
    out.push(road.x, road.z, road.yLdu, road.rot, s.minX, s.minZ, s.columns, s.rows);
    for (let i = 0; i < s.columns * s.rows; i++) {
      out.push(s.topSixteenths[i] ?? 0, s.topSixteenths[i] === undefined ? 0 : (s.road[i] ?? 0));
    }
  }

  const placedAt = out.length;
  out.push(0);
  let placed = 0;
  const partRamps = parts.map((part) => rampIndex.get(part.id));
  for (const model of models) {
    const { partIndex, count, matrices } = model.placeable.partTransforms;
    for (let i = 0; i < count; i++) {
      const ramp = partRamps[partIndex[i] ?? -1];
      if (ramp === undefined) continue;
      const h = model.handle;
      out.push(ramp, h.x, h.yPlates * PLATE_LDU, h.z, h.rot);
      const stride = matrices.length / count;
      for (const value of matrices.subarray(i * stride, (i + 1) * stride)) out.push(value);
      placed++;
    }
  }
  out[placedAt] = placed;

  const studsAt = out.length;
  out.push(0);
  let studModels = 0;
  for (const model of models) {
    const h = model.handle;
    if (!isRot90(h.rot)) continue;
    const lattice = model.placeable.studLattice;
    const y = h.yPlates * PLATE_LDU;
    const at = out.length;
    out.push(h.x, y, h.z, h.rot, 0);
    let count = 0;
    for (let i = 0; i < lattice.onLattice.length; i++) {
      const base = lattice.baseLdu[i] ?? 0;
      if (lattice.onLattice[i] !== 1) continue;
      out.push(lattice.cellX[i] ?? 0, lattice.cellZ[i] ?? 0, base);
      count++;
    }
    if (count === 0) out.length = at;
    else {
      out[at + 4] = count;
      studModels++;
    }
  }
  out[studsAt] = studModels;
  return Float64Array.from(out);
}

export function decodeCrossingCheck(
  output: Float64Array,
  facts: LevelCrossingFacts,
): ReadonlyArray<CrossingCheckResult> {
  let at = 0;
  const next = (): number => output[at++] ?? 0;
  const result: CrossingCheckResult[] = [];
  const count = next();
  for (let i = 0; i < count; i++) {
    const tracks: number[] = [];
    const trackCount = next();
    for (let t = 0; t < trackCount; t++) tracks.push(next());
    const x = next();
    const z = next();
    const placed = next();
    const missingCount = next();
    const missing: MissingCrossingPiece[] = [];
    for (let m = 0; m < missingCount; m++) {
      const kind = next();
      const ramp = next();
      missing.push({
        kind: kind === 0 ? "ramp" : "noRamp",
        part: facts.ramps[ramp]?.part ?? null,
        x: next(),
        z: next(),
        riseX: next(),
        riseZ: next(),
      });
    }
    result.push({ tracks, x, z, placed, missing });
  }
  return result;
}

export interface CrossingCheckSource {
  crossingCheckInput(): CrossingCheckInput | null;
  crossingOwners(pieces: ReadonlyArray<number>): ReadonlyArray<CrossingOwner>;
}

function side(piece: MissingCrossingPiece): string {
  if (piece.riseX !== 0) return piece.riseX > 0 ? "+x" : "−x";
  return piece.riseZ > 0 ? "+z" : "−z";
}

function sameInput(a: CrossingCheckInput, b: CrossingCheckInput): boolean {
  return (
    a.facts === b.facts &&
    a.parts === b.parts &&
    a.roads === b.roads &&
    a.pieces === b.pieces &&
    a.models === b.models &&
    a.modelsVersion === b.modelsVersion
  );
}

export class CrossingChecker {
  private last: CrossingCheckInput | null = null;
  private generation = 0;
  private running = false;
  private queued: (() => void) | null = null;
  private describe: (() => ReadonlyArray<PlanCrossing>) | null = null;

  constructor(
    private readonly source: CrossingCheckSource,
    private readonly plans: Pick<IPlanService, "setCrossings" | "location">,
  ) {}

  relocate(): void {
    if (this.describe !== null) this.plans.setCrossings(this.describe());
  }

  refresh(hasCrossings: boolean, force = false): void {
    const input = hasCrossings ? this.source.crossingCheckInput() : null;
    if (input === null) {
      this.generation++;
      this.last = null;
      this.queued = null;
      this.describe = null;
      this.plans.setCrossings([]);
      return;
    }
    if (!force && this.last !== null && sameInput(this.last, input)) {
      this.relocate();
      return;
    }
    this.last = input;
    this.describe = null;
    const generation = ++this.generation;
    this.plans.setCrossings(null);
    const start = (): void => {
      this.running = true;
      const owners = (tracks: ReadonlyArray<number>) =>
        this.source.crossingOwners(tracks.map((t) => input.pieces[t]?.placement ?? -1));
      let request: Promise<Float64Array>;
      try {
        request = runJudge.crossings(encodeCrossingCheck(input));
      } catch (error) {
        request = Promise.reject(error);
      }
      void request
        .then((output) => {
          if (generation !== this.generation) return;
          const results = decodeCrossingCheck(output, input.facts);
          const crossingOwners = results.map((crossing) => owners(crossing.tracks));
          this.describe = () =>
            results.map((crossing, index) => {
              const at = locatedLabel(
                "Level crossing",
                this.plans.location(crossing.x, crossing.z),
              );
              return {
                owners: crossingOwners[index] ?? [],
                missing: crossing.missing.map((piece) => {
                  if (piece.kind === "noRamp") {
                    return `${at}: no crossing ramp fits here. Use straight track across the road so ramps can reach the rail top.`;
                  }
                  const part = piece.part ?? "";
                  const title = input.parts.find((asset) => asset.id === part)?.title ?? part;
                  const missing = locatedLabel(
                    `${part.replace("ldraw:", "")} ${title}`,
                    this.plans.location(piece.x, piece.z),
                  );
                  return `${at}: missing ${missing}, rising toward ${side(piece)}.`;
                }),
              };
            });
          this.relocate();
        })
        .catch(() => {
          if (generation === this.generation) this.plans.setCrossings(null);
        })
        .finally(() => {
          this.running = false;
          const next = this.queued;
          this.queued = null;
          next?.();
        });
    };
    if (this.running) this.queued = start;
    else start();
  }

  dispose(): void {
    this.generation++;
    this.queued = null;
    this.describe = null;
  }
}
