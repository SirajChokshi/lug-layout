import type { LduRect, OutlineRing } from "@brr/domain";
import { STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import type { PlanGlyph, Vec3 } from "@brr/schema/bundle";

const CELLS_PER_STUD = 2;
const COVERED_SHARE = 2;

export interface GlyphColourCells {
  readonly code: number;
  readonly topLdu: number;
  readonly rects: ReadonlyArray<LduRect>;
}

export type GlyphLayers = "one" | "by-height";

export interface SheetColour {
  readonly srgb: number;
  readonly alpha: number;
}

export interface SheetColourPatch extends SheetColour {
  readonly top: number;
  readonly rings: ReadonlyArray<OutlineRing>;
}

export interface GlyphPose {
  readonly x: number;
  readonly yLdu: number;
  readonly z: number;
  readonly rot: number;
}

interface CellRun {
  readonly start: number;
  end: number;
  readonly index: number;
  readonly drop: number;
}

interface OpenRect {
  readonly run: CellRun;
  readonly firstRow: number;
  lastRow: number;
}

class CellTally {
  private readonly indices: number[] = [];
  private readonly counts: number[] = [];
  private readonly drops: number[] = [];
  total = 0;

  clear(): void {
    this.indices.length = 0;
    this.counts.length = 0;
    this.drops.length = 0;
    this.total = 0;
  }

  add(index: number, covered: number, drop: number): void {
    this.total += covered;
    const at = this.indices.indexOf(index);
    if (at < 0) {
      this.indices.push(index);
      this.counts.push(covered);
      this.drops.push(drop);
    } else {
      this.counts[at] = (this.counts[at] ?? 0) + covered;
      this.drops[at] = Math.min(this.drops[at] ?? 0, drop);
    }
  }

  dropOf(index: number): number {
    return this.drops[this.indices.indexOf(index)] ?? 0;
  }

  majority(): number {
    let best = -1;
    let most = 0;
    this.indices.forEach((index, k) => {
      const count = this.counts[k] ?? 0;
      if (count > most || (count === most && index < best)) {
        best = index;
        most = count;
      }
    });
    return best;
  }
}

function cellRuns(
  glyph: PlanGlyph,
  cell: number,
  cellRow: number,
  firstColumn: number,
  lastColumn: number,
  layers: GlyphLayers,
): CellRun[] {
  const half =
    (cell * cell * glyph.samplesPerPixelSide * glyph.samplesPerPixelSide) / COVERED_SHARE;
  const tally = new CellTally();
  const runs: CellRun[] = [];
  const fromZ = Math.max(0, cellRow * cell - glyph.originZ);
  const toZ = Math.min(glyph.depth, (cellRow + 1) * cell - glyph.originZ);
  for (let column = firstColumn; column <= lastColumn; column++) {
    tally.clear();
    const fromX = Math.max(0, column * cell - glyph.originX);
    const toX = Math.min(glyph.width, (column + 1) * cell - glyph.originX);
    for (let z = fromZ; z < toZ; z++) {
      for (let x = fromX; x < toX; x++) {
        const pixel = z * glyph.width + x;
        const covered = glyph.coverage[pixel] ?? 0;
        if (covered > 0) tally.add(glyph.colorIndex[pixel] ?? 0, covered, glyph.drops[pixel] ?? 0);
      }
    }
    if (tally.total < half) continue;
    const index = tally.majority();
    const drop = layers === "one" ? 0 : tally.dropOf(index);
    const last = runs.at(-1);
    if (last && last.index === index && last.drop === drop && last.end === column) {
      last.end = column + 1;
    } else runs.push({ start: column, end: column + 1, index, drop });
  }
  return runs;
}

function runKey(run: CellRun): string {
  return `${run.start}:${run.end}:${run.index}:${run.drop}`;
}

export function glyphColourCells(
  glyph: PlanGlyph,
  [shiftX, shiftY, shiftZ]: Vec3,
  layers: GlyphLayers,
): ReadonlyArray<GlyphColourCells> {
  if (glyph.width === 0) return [];
  const cell = Math.max(1, Math.floor(glyph.pixelsPerStud / CELLS_PER_STUD));
  const cellLdu = (cell * STUD_LDU) / glyph.pixelsPerStud;
  const firstColumn = Math.floor(glyph.originX / cell);
  const lastColumn = Math.floor((glyph.originX + glyph.width - 1) / cell);
  const firstRow = Math.floor(glyph.originZ / cell);
  const lastRow = Math.floor((glyph.originZ + glyph.depth - 1) / cell);
  const closed: OpenRect[] = [];
  let open = new Map<string, OpenRect>();
  for (let row = firstRow; row <= lastRow; row++) {
    const next = new Map<string, OpenRect>();
    for (const run of cellRuns(glyph, cell, row, firstColumn, lastColumn, layers)) {
      const key = runKey(run);
      const extended = open.get(key);
      if (extended) {
        extended.lastRow = row;
        open.delete(key);
        next.set(key, extended);
      } else {
        next.set(key, { run, firstRow: row, lastRow: row });
      }
    }
    closed.push(...open.values());
    open = next;
  }
  closed.push(...open.values());
  const patches = new Map<string, { code: number; topLdu: number; rects: LduRect[] }>();
  for (const { run, firstRow: top, lastRow: bottom } of closed) {
    const key = `${run.index}:${run.drop}`;
    const patch = patches.get(key) ?? {
      code: glyph.colors[run.index] ?? 0,
      topLdu: glyph.topLdu + shiftY - run.drop,
      rects: [],
    };
    patch.rects.push({
      minX: run.start * cellLdu + shiftX,
      minZ: top * cellLdu + shiftZ,
      maxX: run.end * cellLdu + shiftX,
      maxZ: (bottom + 1) * cellLdu + shiftZ,
    });
    patches.set(key, patch);
  }
  return [...patches.values()]
    .map(({ code, topLdu, rects }) => ({
      code,
      topLdu,
      rects: rects.toSorted((a, b) => a.minZ - b.minZ || a.minX - b.minX),
    }))
    .toSorted((a, b) => a.topLdu - b.topLdu || a.code - b.code);
}

function posedRing(
  rect: LduRect,
  pose: GlyphPose,
  cos: number,
  sin: number,
  clip: LduRect,
): OutlineRing | null {
  const ax = pose.x + cos * rect.minX + sin * rect.minZ;
  const az = pose.z - sin * rect.minX + cos * rect.minZ;
  const bx = pose.x + cos * rect.maxX + sin * rect.maxZ;
  const bz = pose.z - sin * rect.maxX + cos * rect.maxZ;
  const minX = Math.max(Math.min(ax, bx), clip.minX);
  const minZ = Math.max(Math.min(az, bz), clip.minZ);
  const maxX = Math.min(Math.max(ax, bx), clip.maxX);
  const maxZ = Math.min(Math.max(az, bz), clip.maxZ);
  if (minX >= maxX || minZ >= maxZ) return null;
  return [
    [minX, minZ],
    [maxX, minZ],
    [maxX, maxZ],
    [minX, maxZ],
  ];
}

export function posedColourPatches(
  cells: ReadonlyArray<GlyphColourCells>,
  pose: GlyphPose,
  clip: LduRect,
  colourOf: (code: number) => SheetColour,
): ReadonlyArray<SheetColourPatch> {
  if (!isRot90(pose.rot)) throw new Error(`rotation ${pose.rot} is not a quarter turn 0-3`);
  const cos = rot90Cos(pose.rot);
  const sin = rot90Sin(pose.rot);
  const patches = new Map<string, { colour: SheetColour; top: number; rings: OutlineRing[] }>();
  for (const { code, topLdu, rects } of cells) {
    const colour = colourOf(code);
    const key = `${colour.srgb}:${colour.alpha}:${topLdu}`;
    const patch = patches.get(key) ?? { colour, top: pose.yLdu + topLdu, rings: [] };
    for (const rect of rects) {
      const ring = posedRing(rect, pose, cos, sin, clip);
      if (ring) patch.rings.push(ring);
    }
    patches.set(key, patch);
  }
  return [...patches.values()]
    .filter((patch) => patch.rings.length > 0)
    .map(({ colour, top, rings }) => ({ srgb: colour.srgb, alpha: colour.alpha, top, rings }));
}
