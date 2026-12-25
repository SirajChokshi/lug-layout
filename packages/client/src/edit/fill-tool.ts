import type { LduRect, PlacementRequest } from "@brr/domain";
import { CHUNK_STUDS, STUD_LDU } from "@brr/math";
import { GUIDE_GRID_STUDS, type GuideKind, type GuideSegment } from "@brr/render";
import type { LocalBox } from "./local-box.ts";
import { posedBox } from "./placed-chunks.ts";
import { areaText, type LabelView } from "./size-labels.ts";

export const OWN_SIZE_FILL_STUDS = 1;
export const DEFAULT_FILL_GRID_STUDS = OWN_SIZE_FILL_STUDS;
const FILL_GRID_STUDS: ReadonlyArray<number> = [
  OWN_SIZE_FILL_STUDS,
  GUIDE_GRID_STUDS,
  CHUNK_STUDS / 2,
  CHUNK_STUDS,
];

export function fillGridText(studs: number): string {
  return studs === OWN_SIZE_FILL_STUDS ? "own size" : `${studs}-stud grid`;
}

export interface FillFootprint {
  readonly cellX0: number;
  readonly cellZ0: number;
  readonly width: number;
  readonly depth: number;
}
export const MAX_FILL_TILES = 1024;

export function nextFillGrid(studs: number): number {
  const at = FILL_GRID_STUDS.indexOf(studs);
  return FILL_GRID_STUDS[(at + 1) % FILL_GRID_STUDS.length] ?? DEFAULT_FILL_GRID_STUDS;
}

export interface FillView {
  readonly wanted: number;
  readonly refused: number;
  readonly alreadyThere: number;
  readonly overLimit: boolean;
}

export type FillTileState = "free" | "refused" | "already-there";

const FREE_TILE = 0;
const REFUSED_TILE = 1;
const ALREADY_THERE_TILE = 2;

function tileCode(state: FillTileState): number {
  switch (state) {
    case "free":
      return FREE_TILE;
    case "refused":
      return REFUSED_TILE;
    case "already-there":
      return ALREADY_THERE_TILE;
    default: {
      const unhandled: never = state;
      throw new Error(`unhandled fill tile state ${String(unhandled)}`);
    }
  }
}

interface TileFrame {
  readonly pitchX: number;
  readonly pitchZ: number;
  readonly offsetX: number;
  readonly offsetZ: number;
}

interface TileGrid {
  readonly cornerX: number;
  readonly cornerZ: number;
  readonly columns: number;
  readonly rows: number;
}

const FILL_LABEL_ID = "fill";
const NO_GRIDS: ReadonlyArray<TileGrid> = [];

function latticeCeil(ldu: number): number {
  return Math.ceil(ldu / STUD_LDU) * STUD_LDU + 0;
}

function pitchOf(reach: number, gridLdu: number): number {
  return Math.max(1, Math.ceil(reach / gridLdu)) * gridLdu;
}

function footprintBox({ cellX0, cellZ0, width, depth }: FillFootprint): LocalBox {
  return {
    min: [cellX0 * STUD_LDU, 0, cellZ0 * STUD_LDU],
    max: [(cellX0 + width) * STUD_LDU, 0, (cellZ0 + depth) * STUD_LDU],
  };
}

function tileFrame(footprint: FillFootprint, rot: number, gridLdu: number): TileFrame {
  const turned = posedBox(footprintBox(footprint), 0, 0, 0, rot);
  return {
    pitchX: pitchOf(turned.maxX - turned.minX, gridLdu),
    pitchZ: pitchOf(turned.maxZ - turned.minZ, gridLdu),
    offsetX: -turned.minX + 0,
    offsetZ: -turned.minZ + 0,
  };
}

function span(
  firstCorner: number,
  pitch: number,
  end: number,
  forward: boolean,
): readonly [number, number] {
  if (forward) return [firstCorner, Math.max(1, Math.ceil((end - firstCorner) / pitch))];
  const far = firstCorner + pitch;
  const count = Math.max(1, Math.ceil((far - end) / pitch));
  return [far - count * pitch, count];
}

function boundsOf(rects: ReadonlyArray<LduRect>): LduRect {
  return {
    minX: Math.min(...rects.map((rect) => rect.minX)),
    minZ: Math.min(...rects.map((rect) => rect.minZ)),
    maxX: Math.max(...rects.map((rect) => rect.maxX)),
    maxZ: Math.max(...rects.map((rect) => rect.maxZ)),
  };
}

function grownBy(rect: LduRect, by: number): LduRect {
  return {
    minX: rect.minX - by,
    minZ: rect.minZ - by,
    maxX: rect.maxX + by,
    maxZ: rect.maxZ + by,
  };
}

function overlaps(a: LduRect, b: LduRect): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;
}

function cutsBetween(from: number, to: number, edges: ReadonlyArray<number>): number[] {
  const inside = edges.filter((edge) => edge > from && edge < to);
  return [...new Set([from, ...inside, to])].toSorted((a, b) => a - b);
}

function coveredBy(tile: LduRect, rects: ReadonlyArray<LduRect>): boolean {
  const xs = cutsBetween(
    tile.minX,
    tile.maxX,
    rects.flatMap((rect) => [rect.minX, rect.maxX]),
  );
  const zs = cutsBetween(
    tile.minZ,
    tile.maxZ,
    rects.flatMap((rect) => [rect.minZ, rect.maxZ]),
  );
  for (let i = 1; i < xs.length; i++) {
    const x = ((xs[i - 1] ?? 0) + (xs[i] ?? 0)) / 2;
    for (let k = 1; k < zs.length; k++) {
      const z = ((zs[k - 1] ?? 0) + (zs[k] ?? 0)) / 2;
      const held = rects.some(
        (rect) => x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ,
      );
      if (!held) return false;
    }
  }
  return true;
}

function sameGrid(a: TileGrid | undefined, b: TileGrid): boolean {
  return (
    a !== undefined &&
    a.cornerX === b.cornerX &&
    a.cornerZ === b.cornerZ &&
    a.columns === b.columns &&
    a.rows === b.rows
  );
}

function segment(
  kind: GuideKind,
  y: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): GuideSegment {
  return { kind, ax, ay: y, az, bx, by: y, bz };
}

export interface FillAnchor {
  readonly x: number;
  readonly z: number;
  readonly copyYPlates: number | null;
}

export class FillTool {
  private readonly tileX = new Int32Array(MAX_FILL_TILES);
  private readonly tileZ = new Int32Array(MAX_FILL_TILES);
  private readonly tileY = new Int16Array(MAX_FILL_TILES);
  private readonly stateAt = new Uint8Array(MAX_FILL_TILES);
  private frame: TileFrame | null = null;
  private grids: ReadonlyArray<TileGrid> = NO_GRIDS;
  private wantedTiles = 0;
  private laidTiles = 0;
  private refusedTiles = 0;
  private alreadyThereTiles = 0;
  private pressX = 0;
  private pressZ = 0;
  private endX = 0;
  private endZ = 0;
  private anchorX = 0;
  private anchorZ = 0;
  private anchorCopyYPlates: number | null = null;
  private dragging = false;
  private moved = false;
  private dropped = false;

  constructor(private readonly y: number) {}

  get drafting(): boolean {
    return this.dragging;
  }

  get previewing(): boolean {
    return this.dragging && this.moved && !this.dropped;
  }

  get cancelled(): boolean {
    return this.dropped;
  }

  get laid(): number {
    return this.laidTiles;
  }

  get wanted(): number {
    return this.wantedTiles;
  }

  get refused(): number {
    return this.refusedTiles;
  }

  get alreadyThere(): number {
    return this.alreadyThereTiles;
  }

  get copyYPlates(): number | null {
    return this.anchorCopyYPlates;
  }

  get overLimit(): boolean {
    return this.wantedTiles > MAX_FILL_TILES;
  }

  xAt(tile: number): number {
    return this.tileX[tile] ?? 0;
  }

  zAt(tile: number): number {
    return this.tileZ[tile] ?? 0;
  }

  begin(
    footprint: FillFootprint,
    rot: number,
    gridLdu: number,
    anchor: FillAnchor,
    x: number,
    z: number,
  ): void {
    this.pressX = x;
    this.pressZ = z;
    this.endX = x;
    this.endZ = z;
    this.anchorX = anchor.x;
    this.anchorZ = anchor.z;
    this.anchorCopyYPlates = anchor.copyYPlates;
    this.dragging = true;
    this.moved = false;
    this.dropped = false;
    this.reframe(footprint, rot, gridLdu);
  }

  reframe(footprint: FillFootprint, rot: number, gridLdu: number): boolean {
    this.frame = tileFrame(footprint, rot, gridLdu);
    this.clear();
    return this.relayout();
  }

  drag(x: number, z: number): boolean {
    if (!this.dragging || this.dropped) return false;
    this.endX = x;
    this.endZ = z;
    if (!this.moved) {
      const sameStud =
        Math.round(x / STUD_LDU) === Math.round(this.pressX / STUD_LDU) &&
        Math.round(z / STUD_LDU) === Math.round(this.pressZ / STUD_LDU);
      if (sameStud) return false;
      this.moved = true;
    }
    return this.relayout();
  }

  end(): void {
    this.dragging = false;
  }

  cancel(): void {
    this.dropped = this.dragging;
    this.moved = false;
    this.clear();
  }

  layTables(
    footprint: FillFootprint,
    rot: number,
    gridLdu: number,
    tops: ReadonlyArray<ReadonlyArray<LduRect>>,
    overhangLdu: number,
  ): void {
    const frame = tileFrame(footprint, rot, gridLdu);
    this.frame = frame;
    this.anchorCopyYPlates = null;
    this.dragging = false;
    this.moved = false;
    this.dropped = false;
    this.clear();
    tops.forEach((top, at) => {
      if (top.length === 0) return;
      const others = tops.flatMap((other, i) => (i === at ? [] : other));
      const reach = top.map((table) => grownBy(table, overhangLdu));
      const bounds = boundsOf(top);
      const cornerX = latticeCeil(bounds.minX);
      const cornerZ = latticeCeil(bounds.minZ);
      const columns = Math.floor((bounds.maxX + overhangLdu - cornerX) / frame.pitchX);
      const rows = Math.floor((bounds.maxZ + overhangLdu - cornerZ) / frame.pitchZ);
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const minX = cornerX + column * frame.pitchX;
          const minZ = cornerZ + row * frame.pitchZ;
          const tile = { minX, minZ, maxX: minX + frame.pitchX, maxZ: minZ + frame.pitchZ };
          if (!coveredBy(tile, reach) || others.some((other) => overlaps(tile, other))) continue;
          this.wantedTiles += 1;
          this.layTile(frame, minX, minZ);
        }
      }
    });
  }

  settle(tile: number, yPlates: number, state: FillTileState): void {
    this.tileY[tile] = yPlates;
    const was = this.stateAt[tile] ?? FREE_TILE;
    const now = tileCode(state);
    this.stateAt[tile] = now;
    this.refusedTiles += (now === REFUSED_TILE ? 1 : 0) - (was === REFUSED_TILE ? 1 : 0);
    this.alreadyThereTiles +=
      (now === ALREADY_THERE_TILE ? 1 : 0) - (was === ALREADY_THERE_TILE ? 1 : 0);
  }

  requests(refId: number, colorId: number, rot: number, layer: number): PlacementRequest[] {
    const requests: PlacementRequest[] = [];
    if (this.overLimit) return requests;
    for (let tile = 0; tile < this.laidTiles; tile++) {
      if (this.stateAt[tile] !== FREE_TILE) continue;
      requests.push({
        placement: null,
        to: {
          refId,
          colorId,
          x: this.tileX[tile] ?? 0,
          z: this.tileZ[tile] ?? 0,
          yPlates: this.tileY[tile] ?? 0,
          rot,
          layer,
          group: null,
        },
      });
    }
    return requests;
  }

  view(): FillView {
    return {
      wanted: this.wantedTiles,
      refused: this.refusedTiles,
      alreadyThere: this.alreadyThereTiles,
      overLimit: this.overLimit,
    };
  }

  guides(out: GuideSegment[]): void {
    const frame = this.frame;
    const { y } = this;
    if (!this.previewing || !frame) return;
    const over = this.overLimit;
    for (const grid of this.grids) {
      const minX = grid.cornerX;
      const minZ = grid.cornerZ;
      const maxX = minX + grid.columns * frame.pitchX;
      const maxZ = minZ + grid.rows * frame.pitchZ;
      const kind: GuideKind = over ? "refused" : "draft";
      const columnLines = over ? 1 : grid.columns;
      const rowLines = over ? 1 : grid.rows;
      for (let c = 0; c <= columnLines; c++) {
        const x = c === columnLines ? maxX : minX + c * frame.pitchX;
        out.push(segment(kind, y, x, minZ, x, maxZ));
      }
      for (let r = 0; r <= rowLines; r++) {
        const z = r === rowLines ? maxZ : minZ + r * frame.pitchZ;
        out.push(segment(kind, y, minX, z, maxX, z));
      }
    }
    if (over) return;
    for (let tile = 0; tile < this.laidTiles; tile++) {
      if (this.stateAt[tile] !== REFUSED_TILE) continue;
      const minX = (this.tileX[tile] ?? 0) - frame.offsetX;
      const minZ = (this.tileZ[tile] ?? 0) - frame.offsetZ;
      const maxX = minX + frame.pitchX;
      const maxZ = minZ + frame.pitchZ;
      out.push(
        segment("refused", y, minX, minZ, maxX, maxZ),
        segment("refused", y, maxX, minZ, minX, maxZ),
      );
    }
  }

  label(): LabelView | null {
    const frame = this.frame;
    const grid = this.grids[0];
    if (!this.previewing || !frame || !grid) return null;
    const width = grid.columns * frame.pitchX;
    const depth = grid.rows * frame.pitchZ;
    const counts = this.overLimit
      ? `${this.wantedTiles} tiles, at most ${MAX_FILL_TILES} in one fill`
      : this.countsText();
    return {
      id: FILL_LABEL_ID,
      kind: "draft",
      text: `${grid.columns} × ${grid.rows} · ${areaText(width, depth)} · ${counts}`,
      x: grid.cornerX + width / 2,
      y: this.y,
      z: grid.cornerZ + depth / 2,
    };
  }

  private countsText(): string {
    const placing = this.laidTiles - this.refusedTiles - this.alreadyThereTiles;
    const there = this.alreadyThereTiles > 0 ? `, ${this.alreadyThereTiles} already there` : "";
    const refused = this.refusedTiles > 0 ? `, ${this.refusedTiles} refused` : "";
    return `${placing} to place${there}${refused}`;
  }

  private relayout(): boolean {
    const frame = this.frame;
    if (!this.moved || !frame) return false;
    const [cornerX, columns] = span(
      this.anchorX - frame.offsetX,
      frame.pitchX,
      this.endX,
      this.endX >= this.pressX,
    );
    const [cornerZ, rows] = span(
      this.anchorZ - frame.offsetZ,
      frame.pitchZ,
      this.endZ,
      this.endZ >= this.pressZ,
    );
    const grid = { cornerX, cornerZ, columns, rows };
    if (sameGrid(this.grids[0], grid)) return false;
    this.clear();
    this.grids = [grid];
    this.lay(frame, grid);
    return true;
  }

  private clear(): void {
    this.grids = NO_GRIDS;
    this.wantedTiles = 0;
    this.laidTiles = 0;
    this.refusedTiles = 0;
    this.alreadyThereTiles = 0;
  }

  private lay(frame: TileFrame, grid: TileGrid): void {
    this.wantedTiles += grid.columns * grid.rows;
    for (let row = 0; row < grid.rows; row++) {
      for (let column = 0; column < grid.columns; column++) {
        if (this.laidTiles >= MAX_FILL_TILES) return;
        this.layTile(
          frame,
          grid.cornerX + column * frame.pitchX,
          grid.cornerZ + row * frame.pitchZ,
        );
      }
    }
  }

  private layTile(frame: TileFrame, cornerX: number, cornerZ: number): void {
    const tile = this.laidTiles;
    if (tile >= MAX_FILL_TILES) return;
    this.tileX[tile] = cornerX + frame.offsetX;
    this.tileZ[tile] = cornerZ + frame.offsetZ;
    this.tileY[tile] = 0;
    this.stateAt[tile] = FREE_TILE;
    this.laidTiles = tile + 1;
  }
}
