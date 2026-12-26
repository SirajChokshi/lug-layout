import { afterEach, expect, it, vi } from "vitest";
import type { DrawItem } from "./draw-list.ts";
import { PngSheetWriter } from "./png-sheet-writer.ts";
import { PAINTS } from "./sheet-paints.ts";
import { CourierTypeface } from "./sheet-typeface.ts";
import { SvgSheetWriter } from "./svg-sheet-writer.ts";

const PAGE_WIDTH_MM = 300;
const TALL_PAGE_MM = 1200;
const TILE_HEIGHT_MM = 600;

class DecodedImage {
  src = "";
  readonly naturalWidth = 8;
  readonly naturalHeight = 8;

  async decode(): Promise<void> {}
}

class BlankCanvas {
  constructor(
    public width: number,
    public height: number,
  ) {}

  getContext(): unknown {
    return {
      canvas: this,
      clearRect: () => undefined,
      drawImage: () => undefined,
      getImageData: () => undefined,
    };
  }

  async convertToBlob(): Promise<Blob> {
    return new Blob([Uint8Array.of(0)]);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Written {
  readonly fileName: string;
  readonly drawn: ReadonlyArray<string>;
}

async function written(heightMm: number, items: ReadonlyArray<DrawItem>): Promise<Written> {
  vi.stubGlobal("Image", DecodedImage);
  vi.stubGlobal("OffscreenCanvas", BlankCanvas);
  const typeface = new CourierTypeface();
  const svg = new SvgSheetWriter(typeface);
  const drawn = vi.spyOn(svg, "pageSvg");
  const writer = new PngSheetWriter(typeface, svg, "Not a LEGO product.", async () => undefined);
  const file = await writer.write(
    {
      title: "Show",
      pages: [{ name: "sheet", size: { widthMm: PAGE_WIDTH_MM, heightMm }, items }],
    },
    "show",
  );
  return {
    fileName: file.fileName,
    drawn: drawn.mock.results.map((result) => String(result.value)),
  };
}

function table(heightMm: number): DrawItem {
  return {
    kind: "rect",
    role: "table",
    paint: PAINTS.table,
    box: { x: 20, y: 20, width: 200, height: heightMm },
  };
}

it("keeps a table that runs on down the page out of the footer of each tile a tall PNG is split into", async () => {
  const { fileName, drawn } = await written(TALL_PAGE_MM, [table(TALL_PAGE_MM - 40)]);
  expect(fileName).toBe("show.png.zip");
  expect(drawn).toEqual([
    expect.stringContaining(
      `<clipPath id="clip-1"><rect x="0" y="0" width="${PAGE_WIDTH_MM}" height="${TILE_HEIGHT_MM}"/></clipPath>\n<g class="tile" clip-path="url(#clip-1)">`,
    ),
    expect.stringContaining(
      `<clipPath id="clip-1"><rect x="0" y="${TILE_HEIGHT_MM}" width="${PAGE_WIDTH_MM}" height="${TILE_HEIGHT_MM}"/></clipPath>\n<g class="tile" transform="translate(0 -${TILE_HEIGHT_MM})" clip-path="url(#clip-1)">`,
    ),
  ]);
  for (const tile of drawn) expect(tile).toContain('class="footer"');
});

it("draws a PNG that fits one image whole, with no footer and nothing to clip", async () => {
  const { fileName, drawn } = await written(200, [table(100)]);
  expect(fileName).toBe("show.png");
  expect(drawn).toEqual([expect.not.stringMatching(/clip-path|class="footer"/u)]);
});
