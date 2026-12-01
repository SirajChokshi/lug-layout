import { inject, injectable } from "inversify";
import { SHEET_TYPEFACE, SVG_SHEET_WRITER, TRADEMARK_DISCLAIMER } from "../tokens.ts";
import { DrawBounds } from "./draw-bounds.ts";
import { group, IDENTITY, translation, type Box, type DrawItem } from "./draw-list.ts";
import type { PageSize } from "./paper.ts";
import {
  IMAGE_PIXELS_PER_MM,
  MAX_IMAGE_PX,
  packedSheetFile,
  SHEET_CREDIT,
  type ISheetWriter,
  type SheetDocument,
  type SheetEntry,
  type SheetFile,
  type SheetPage,
} from "./sheet-document.ts";
import { plural, text } from "./sheet-blocks.ts";
import { PAINTS, SMALL_MM, textStyle } from "./sheet-paints.ts";
import type { ISheetTypeface } from "./sheet-typeface.ts";
import type { ISvgSheetWriter } from "./svg-sheet-writer.ts";
import { TileGrid } from "./tile-grid.ts";

const TILE_FOOTER_LINES = 2;
const TILE_FOOTER_LINE_MM = 4;
const TILE_FOOTER_MM = 2 * SMALL_MM + (TILE_FOOTER_LINES - 1) * TILE_FOOTER_LINE_MM;
const TILE_FOOTER_INSET_MM = SMALL_MM / 2;

function pixels(mm: number): number {
  return mm * IMAGE_PIXELS_PER_MM;
}

function tilesAlong(
  mm: number,
  reservedPx: number,
): { readonly count: number; readonly px: number } {
  const total = Math.ceil(pixels(mm));
  const count = Math.ceil(total / (MAX_IMAGE_PX - reservedPx));
  return { count, px: Math.ceil(total / count) };
}

function pixelGrid(size: PageSize): TileGrid {
  const across = tilesAlong(size.widthMm, 0);
  const whole = tilesAlong(size.heightMm, 0);
  const down =
    across.count * whole.count === 1 ? whole : tilesAlong(size.heightMm, pixels(TILE_FOOTER_MM));
  return new TileGrid(
    across.count,
    down.count,
    { widthMm: across.px / IMAGE_PIXELS_PER_MM, heightMm: down.px / IMAGE_PIXELS_PER_MM },
    0,
    [0, 0],
  );
}

function tilingNote(name: string, grid: TileGrid): string {
  const { widthMm, heightMm } = grid.windowSize;
  return `Page ${name} is split into ${plural(grid.columns, "column", "columns")} and ${plural(grid.rows, "row", "rows")} of ${pixels(widthMm)} × ${pixels(heightMm + TILE_FOOTER_MM)} px tiles, ${name}-A1 to ${name}-${grid.name(grid.columns - 1, grid.rows - 1)}, each with ${pixels(heightMm)} px of the page above a ${pixels(TILE_FOOTER_MM)} px footer, so no tile is over ${MAX_IMAGE_PX} px a side.`;
}

async function rasterized(svg: string): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("this browser has no 2D canvas to draw a PNG on");
    context.drawImage(image, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

@injectable()
export class PngSheetWriter implements ISheetWriter {
  private readonly bounds: DrawBounds;

  constructor(
    @inject(SHEET_TYPEFACE) typeface: ISheetTypeface,
    @inject(SVG_SHEET_WRITER) private readonly svg: ISvgSheetWriter,
    @inject(TRADEMARK_DISCLAIMER) private readonly disclaimer: string,
  ) {
    this.bounds = new DrawBounds(typeface);
  }

  async write(document: SheetDocument, baseName: string): Promise<SheetFile> {
    const entries: SheetEntry[] = [];
    const notes: string[] = [];
    for (const page of document.pages) {
      const grid = pixelGrid(page.size);
      if (grid.count > 1) notes.push(tilingNote(page.name, grid));
      for (let row = 0; row < grid.rows; row++) {
        for (let column = 0; column < grid.columns; column++) {
          const tile = this.tile(page, grid.window(column, row), grid.count > 1);
          const svg = this.svg.pageSvg(tile, document.title, IMAGE_PIXELS_PER_MM);
          entries.push({
            name: grid.count === 1 ? page.name : `${page.name}-${grid.name(column, row)}`,
            bytes: await rasterized(svg),
          });
        }
      }
    }
    return packedSheetFile(baseName, "png", "image/png", entries, document.pages.length, notes);
  }

  private tile(page: SheetPage, window: Box, footed: boolean): SheetPage {
    const height = window.height + (footed ? TILE_FOOTER_MM : 0);
    return {
      name: page.name,
      size: { widthMm: window.width, heightMm: height },
      items: [
        {
          kind: "rect",
          role: "page",
          paint: PAINTS.page,
          box: { x: 0, y: 0, width: window.width, height },
        },
        group(
          "tile",
          this.bounds.culled(page.items, IDENTITY, window),
          translation(-window.x, -window.y),
        ),
        ...(footed ? this.footer(window) : []),
      ],
    };
  }

  private footer(window: Box): DrawItem[] {
    return [
      {
        kind: "line",
        role: "rule",
        paint: PAINTS.rule,
        from: [0, window.height],
        to: [window.width, window.height],
      },
      ...[this.disclaimer, SHEET_CREDIT].map((line, i) =>
        text(
          [
            SMALL_MM,
            window.height +
              TILE_FOOTER_MM -
              TILE_FOOTER_INSET_MM -
              (TILE_FOOTER_LINES - 1 - i) * TILE_FOOTER_LINE_MM,
          ],
          line,
          textStyle(SMALL_MM),
          "footer",
        ),
      ),
    ];
  }
}
