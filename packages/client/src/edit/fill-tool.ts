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

function latticeFloor(ldu: number): number {
  return Math.floor(ldu / STUD_LDU) * STUD_LDU + 0;
}

export function turnedFrame(footprint: FillFootprint, rot: number, gridLdu: number): TileFrame {
  return tileFrame(footprint, rot, gridLdu);
}

export class TableGround {
  readonly minX: number;
  readonly minZ: number;
  readonly columns: number;
  readonly rows: number;
  private readonly taken: Uint8Array;

  constructor(table: LduRect) {
    this.minX = latticeCeil(table.minX);
    this.minZ = latticeCeil(table.minZ);
    this.columns = Math.max(0, Math.floor((table.maxX - this.minX) / STUD_LDU));
    this.rows = Math.max(0, Math.floor((table.maxZ - this.minZ) / STUD_LDU));
    this.taken = new Uint8Array(this.columns * this.rows);
  }

  isFree(column: number, row: number): boolean {
    return this.taken[row * this.columns + column] === 0;
  }

  fits(column: number, row: number, wide: number, deep: number): boolean {
    if (column + wide > this.columns || row + deep > this.rows) return false;
    for (let r = row; r < row + deep; r++) {
      const start = r * this.columns;
      for (let c = column; c < column + wide; c++) {
        if (this.taken[start + c] !== 0) return false;
      }
    }
    return true;
  }

  take(column: number, row: number, wide: number, deep: number): void {
    for (let r = row; r < Math.min(this.rows, row + deep); r++) {
      const start = r * this.columns;
      for (let c = column; c < Math.min(this.columns, column + wide); c++)
        this.taken[start + c] = 1;
    }
  }

  block(minX: number, minZ: number, maxX: number, maxZ: number): void {
    if (maxX <= minX || maxZ <= minZ) return;
    const c0 = Math.max(0, Math.round((latticeFloor(minX) - this.minX) / STUD_LDU));
    const r0 = Math.max(0, Math.round((latticeFloor(minZ) - this.minZ) / STUD_LDU));
    const c1 = Math.min(this.columns, Math.round((latticeCeil(maxX) - this.minX) / STUD_LDU));
    const r1 = Math.min(this.rows, Math.round((latticeCeil(maxZ) - this.minZ) / STUD_LDU));
    if (c1 > c0 && r1 > r0) this.take(c0, r0, c1 - c0, r1 - r0);
  }

  freeCells(): number {
    let free = 0;
    for (let i = 0; i < this.taken.length; i++) if (this.taken[i] === 0) free++;
    return free;
  }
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

  stateOf(tile: number): FillTileState {
    const code = this.stateAt[tile] ?? FREE_TILE;
    return code === REFUSED_TILE
      ? "refused"
      : code === ALREADY_THERE_TILE
        ? "already-there"
        : "free";
  }

  yAt(tile: number): number {
    return this.tileY[tile] ?? 0;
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
    tables: ReadonlyArray<LduRect>,
  ): void {
    const frame = tileFrame(footprint, rot, gridLdu);
    this.frame = frame;
    this.anchorCopyYPlates = null;
    this.dragging = false;
    this.moved = false;
    this.dropped = false;
    this.clear();
    const grids: TileGrid[] = [];
    for (const table of tables) {
      const cornerX = latticeCeil(table.minX);
      const cornerZ = latticeCeil(table.minZ);
      const columns = Math.floor((table.maxX - cornerX) / frame.pitchX);
      const rows = Math.floor((table.maxZ - cornerZ) / frame.pitchZ);
      if (columns <= 0 || rows <= 0) continue;
      const grid = { cornerX, cornerZ, columns, rows };
      grids.push(grid);
      this.lay(frame, grid);
    }
    this.grids = grids;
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
        const tile = this.laidTiles;
        if (tile >= MAX_FILL_TILES) return;
        this.tileX[tile] = grid.cornerX + column * frame.pitchX + frame.offsetX;
        this.tileZ[tile] = grid.cornerZ + row * frame.pitchZ + frame.offsetZ;
        this.tileY[tile] = 0;
        this.stateAt[tile] = FREE_TILE;
        this.laidTiles = tile + 1;
      }
    }
  }
}
