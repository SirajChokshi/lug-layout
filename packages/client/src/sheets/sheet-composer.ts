import type { LduRect, TableTop } from "@brr/domain";
import { lduFromMm } from "@brr/math";
import { inject, injectable } from "inversify";
import { areaText, cmText, latticeStudsText, lengthText } from "../edit/size-labels.ts";
import type { PlanSheet } from "../plan/plan-sheet.ts";
import { PLAN_DRAWING, SHEET_TILER, SHEET_TYPEFACE } from "../tokens.ts";
import { DrawBounds } from "./draw-bounds.ts";
import { group, IDENTITY, translation, type Box, type DrawItem, type Point } from "./draw-list.ts";
import {
  largestFittingScale,
  scaleText,
  SHEET_SCALE_DENOMINATORS,
  studGridSteps,
  studGridText,
} from "./drawing-scale.ts";
import {
  orientationsFor,
  pageSize,
  paperSize,
  type Orientation,
  type PageSize,
  type PaperSize,
} from "./paper.ts";
import {
  GEOMETRY_LAYERS,
  drawableRings,
  drawsStudGrid,
  segmentLayer,
  type DrawingOptions,
  type IPlanDrawing,
  type LeftOffNote,
  type SheetDrawing,
  type SheetLayerId,
  type TileLabeller,
} from "./plan-drawing.ts";
import { areaViews, tableLabel, type AreaView } from "./sheet-areas.ts";
import {
  CHECK_BAR_MM,
  eventLines,
  eventText,
  PAPER_COMMENT_LINES,
  partsListText,
  placed,
  plural,
  SheetBlocks,
  text,
  verdictText,
  type Block,
  type Legend,
  type TitleContent,
  type TitleLine,
} from "./sheet-blocks.ts";
import {
  fitsOneImage,
  IMAGE_PIXELS_PER_MM,
  imageDenominator,
  MAX_PIXELS_PER_STUD,
  MIN_PIXELS_PER_STUD,
  SHEET_CREDIT,
  sheetLayoutProblems,
  type ResolvedSheetLayout,
  type SheetDocument,
  type SheetLayout,
  type SheetPage,
  type SheetSelection,
} from "./sheet-document.ts";
import { PlacementKey, TableSchedule, type KeyTable } from "./sheet-keys.ts";
import {
  heightEntries,
  legendEntries,
  registrationMark,
  type LegendExtra,
} from "./sheet-legend.ts";
import { PAINTS, SMALL_MM, textStyle, TITLE_MM } from "./sheet-paints.ts";
import { SheetType } from "./sheet-type.ts";
import type { ISheetTypeface } from "./sheet-typeface.ts";
import { TableHeights } from "./table-heights.ts";
import type { ISheetTiler, TileGrid } from "./tile-grid.ts";

export interface ISheetComposer {
  resolved(sheet: PlanSheet, layout: SheetLayout, selection: SheetSelection): ResolvedSheetLayout;
  compose(sheet: PlanSheet, layout: SheetLayout, selection: SheetSelection): SheetDocument;
  drawingPage(sheet: PlanSheet, selection: SheetSelection): SheetPage | null;
}

function sheetTitle(sheet: PlanSheet, selection: SheetSelection): string {
  return selection.name === "" ? sheet.name : `${selection.name} · ${sheet.name}`;
}

class SheetJob {
  readonly layers: ReadonlySet<SheetLayerId>;
  readonly heights: TableHeights | null;
  readonly sheet: PlanSheet;
  readonly table: TableTop | null;
  readonly blocks: SheetBlocks;
  readonly drawing: DrawingOptions;

  constructor(
    view: AreaView,
    readonly selection: SheetSelection,
    readonly type: SheetType,
    typeface: ISheetTypeface,
    first: boolean,
  ) {
    this.sheet = view.sheet;
    this.table = view.table;
    this.layers = new Set(selection.layers);
    this.heights = selection.content === "tables" ? new TableHeights(view.sheet.tables) : null;
    this.blocks = new SheetBlocks(typeface, type, first);
    this.drawing = { type, heights: this.heights, crop: view.crop };
  }

  get sheetTitle(): string {
    return sheetTitle(this.sheet, this.selection);
  }

  get title(): string {
    return this.table === null ? this.sheetTitle : tableLabel(this.table);
  }

  get keySheet(): PlanSheet {
    return {
      ...this.sheet,
      placements: this.sheet.placements.filter((placement) =>
        this.layers.has(segmentLayer(placement.segment)),
      ),
    };
  }

  get indexLayers(): ReadonlySet<SheetLayerId> {
    return new Set([...GEOMETRY_LAYERS].filter((layer) => this.layers.has(layer)));
  }

  mm(baseMm: number): number {
    return this.type.mm(baseMm);
  }

  get footerMm(): number {
    return this.footerLinesMm(PAGE_FOOTER_LINES);
  }

  get tileNameRowMm(): number {
    return TILE_NAME_ROW_LINES * this.type.smallMm * LINE_SPACING;
  }

  tileFooterMm(below: Block): number {
    return this.tileNameRowMm + below.height + this.mm(FOOTER_PAD_MM);
  }

  private footerLinesMm(lines: number): number {
    return lines * this.type.smallMm * LINE_SPACING + this.mm(FOOTER_PAD_MM);
  }
}

const WHOLE_MARGIN_MM = 15;
const DRAWING_MARGIN_MM = 3;
const PAPER_MARGIN_MM = 10;
const GAP_MM = 8;
const PAGE_FOOTER_LINES = 3;
const TILE_NAME_ROW_LINES = 2;
const FOOTER_PAD_MM = 2;
const LINE_SPACING = 1.3;
const REGISTRATION_REACH = 0.45;
const TILE_NAME_GAP_MM = 4;
const CHECK_TICK_MM = 2;
const MIN_KEY_ROWS = 3;
const CONTINUING_ROWS = 2;
const PRINT_AT_100 = "print at 100% (actual size)";
const TILE_INSTRUCTIONS =
  "Print every page at 100% (actual size). Trim one page along a dashed seam and lay it over its neighbour so the registration marks meet.";
const TABLE_PROBLEMS = "Issues on this table";
const PLAN_PROBLEMS = "Plan issues";

type FooterKind =
  | { readonly kind: "disclaimer" }
  | { readonly kind: "page"; readonly label: string }
  | {
      readonly kind: "tile";
      readonly grid: TileGrid;
      readonly column: number;
      readonly row: number;
      readonly denominator: number;
      readonly plan: TileFooterPlan;
    };

interface TileFooterPlan {
  readonly tileBeside: boolean;
  readonly joinsBeside: boolean;
  readonly pageDigits: number;
  readonly heightMm: number;
}

interface TileFooterLines {
  readonly beside: ReadonlyArray<string>;
  readonly below: ReadonlyArray<string>;
}

interface TileLayout {
  readonly page: PaperPage;
  readonly grid: TileGrid;
  readonly plan: TileFooterPlan;
}

function digitCount(count: number): number {
  return String(count).length;
}

function pageLabel(number: number | string, total: number | string): string {
  return `page ${number} of ${total}`;
}

function widestPageLabel(digits: number): string {
  const widest = "9".repeat(digits);
  return pageLabel(widest, widest);
}

function tileLine(grid: TileGrid, column: number, row: number, page: string): string {
  return `tile ${grid.name(column, row)} · column ${column + 1} of ${grid.columns}, row ${row + 1} of ${grid.rows} · ${page}`;
}

function tileGridNote(job: SheetJob, denominator: number): string {
  const grid = drawsStudGrid(job.sheet, job.layers) ? studGridText(denominator) : null;
  return grid === null ? "" : `; ${grid}`;
}

function joinsLine(grid: TileGrid, column: number, row: number): string {
  const neighbours = grid.neighbours(column, row);
  const sides = [
    neighbours.left === null ? null : `left ${neighbours.left}`,
    neighbours.right === null ? null : `right ${neighbours.right}`,
    neighbours.above === null ? null : `above ${neighbours.above}`,
    neighbours.below === null ? null : `below ${neighbours.below}`,
  ].filter((side) => side !== null);
  return sides.length === 0 ? "a single page" : `joins ${sides.join(", ")}`;
}

function gridTiles(grid: TileGrid): ReadonlyArray<readonly [number, number]> {
  const columns = [...Array(grid.columns).keys()];
  return [...Array(grid.rows).keys()].flatMap((row) =>
    columns.map((column) => [column, row] as const),
  );
}

interface PageDraft {
  readonly job: SheetJob;
  readonly name: string;
  readonly summary?: string;
  readonly size: PageSize;
  readonly items: DrawItem[];
  readonly footer: FooterKind;
}

interface KeyRegion {
  readonly page: PageDraft;
  readonly box: Box;
}

type TitleFor = (denominator: number) => TitleContent;

const LONGEST_SCALE = SHEET_SCALE_DENOMINATORS.at(-1) ?? 1;
const GRID_SCALES = SHEET_SCALE_DENOMINATORS.filter(
  (denominator) => studGridSteps(denominator) !== null,
);

interface BodyPage {
  readonly draft: PageDraft;
  readonly regions: ReadonlyArray<KeyRegion>;
  readonly keyWidthMm: number;
  readonly legendApart: Legend | null;
}

interface PaperPage {
  readonly orientation: Orientation;
  readonly size: PageSize;
  readonly content: Box;
}

interface KeyPlacement {
  readonly page: PageDraft;
  readonly block: Block;
  readonly at: Point;
}

interface KeyFlow {
  readonly placements: ReadonlyArray<KeyPlacement>;
  readonly next: number;
  readonly left: KeyRegion[];
}

interface KeyedPages {
  readonly pages: PageDraft[];
  readonly keyPages: number;
}

function paperPage(paper: PaperSize, orientation: Orientation): PaperPage {
  const size = pageSize(paper, orientation);
  return {
    orientation,
    size,
    content: {
      x: PAPER_MARGIN_MM,
      y: PAPER_MARGIN_MM,
      width: size.widthMm - 2 * PAPER_MARGIN_MM,
      height: size.heightMm - 2 * PAPER_MARGIN_MM,
    },
  };
}

function fits(extent: Box, area: Box): boolean {
  return extent.width <= area.width && extent.height <= area.height;
}

function finiteRect(rect: LduRect): boolean {
  return [rect.minX, rect.minZ, rect.maxX, rect.maxZ].every(Number.isFinite);
}

function columnEnd(key: KeyTable, from: number, limit: number): number {
  if (limit >= key.rowCount) return key.rowCount;
  for (let at = limit; at > from; at--) {
    if (key.breaksBefore(at)) return at;
  }
  return limit;
}

function bestBy<T extends object>(candidates: ReadonlyArray<T>, cost: (candidate: T) => number): T {
  let best: T | null = null;
  for (const candidate of candidates) {
    if (best === null || cost(candidate) < cost(best)) best = candidate;
  }
  if (best === null) throw new Error("no candidate layouts");
  return best;
}

const MOST_SHRINK_FOR_THE_KEY = 2;

function largerScales(denominator: number): number[] {
  return SHEET_SCALE_DENOMINATORS.filter((larger) => larger < denominator).toReversed();
}

function nextScaleDown(denominator: number): number | null {
  const at = SHEET_SCALE_DENOMINATORS.indexOf(denominator);
  const next = at < 0 ? undefined : SHEET_SCALE_DENOMINATORS[at + 1];
  return next !== undefined && next <= denominator * MOST_SHRINK_FOR_THE_KEY ? next : null;
}

function tableLine(sheet: PlanSheet, table: TableTop): string {
  const { surface } = table;
  const size = `${cmText(surface.maxX - surface.minX)} × ${cmText(surface.maxZ - surface.minZ)} cm`;
  const high = `${cmText(lduFromMm(table.heightMm))} cm high`;
  const walls = finiteRect(sheet.room)
    ? ` · from the left wall ${lengthText(surface.minX - sheet.room.minX)}, from the back wall ${lengthText(surface.minZ - sheet.room.minZ)}`
    : "";
  return `${size} · ${latticeStudsText(table.studs)} · ${high}${walls}`;
}

interface SideBlock {
  readonly role: string;
  readonly block: Block;
}

interface WholeSide {
  readonly blocks: ReadonlyArray<SideBlock>;
  readonly width: number;
  readonly height: number;
}

interface DrawingView {
  readonly overlay: ReadonlyArray<DrawItem>;
  readonly origin: Point;
  readonly size: PageSize;
}

type Arrangement = "legend-beside" | "legend-below" | "legend-apart";

const ON_THE_PLANS_PAGE: ReadonlyArray<Arrangement> = ["legend-beside", "legend-below"];
const ON_A_PAGE_AFTER: ReadonlyArray<Arrangement> = ["legend-apart"];

interface FitCandidate {
  readonly arrangement: Arrangement;
  readonly page: PaperPage;
  readonly denominator: number;
  readonly keyed: KeyedPages;
}

interface DrawnNotes {
  readonly drawn: boolean;
  readonly leftOff: ReadonlyArray<LeftOffNote>;
}

const NO_NOTES: DrawnNotes = { drawn: false, leftOff: [] };
const WITH_NOTES: DrawnNotes = { drawn: true, leftOff: [] };

function drawnNotes(drawing: SheetDrawing): DrawnNotes {
  return {
    drawn: drawing.layers.some((layer) => layer.id === "notes"),
    leftOff: drawing.leftOff,
  };
}

interface SizedDrawing {
  readonly drawing: SheetDrawing;
  readonly drawn: Box;
}

interface FittedScale extends SizedDrawing {
  readonly legend: Legend;
}

function placedDrawing(
  drawing: SheetDrawing,
  at: Point,
  origin: Point = [drawing.extent.x, drawing.extent.y],
  extra: ReadonlyArray<DrawItem> = [],
): DrawItem {
  return group(
    "drawing",
    [...drawing.layers.flatMap((layer) => layer.items), ...extra],
    translation(at[0] - origin[0], at[1] - origin[1]),
  );
}

function tileContent(
  bounds: DrawBounds,
  drawing: SheetDrawing,
  labels: TileLabeller,
  grid: TileGrid,
): (window: Box) => ReadonlyArray<DrawItem> {
  const covered = grid.covered;
  const reach = grid.overlapMm * REGISTRATION_REACH;
  const overlays: DrawItem[] = [
    ...grid.seamsX().map((x): DrawItem => ({
      kind: "line",
      role: "seam",
      paint: PAINTS.seam,
      from: [x, covered.y],
      to: [x, covered.y + covered.height],
    })),
    ...grid.seamsY().map((y): DrawItem => ({
      kind: "line",
      role: "seam",
      paint: PAINTS.seam,
      from: [covered.x, y],
      to: [covered.x + covered.width, y],
    })),
    ...grid.marks().flatMap((mark) => registrationMark(mark, reach)),
  ];
  const drawn = bounds.index(
    drawing.layers.filter((layer) => layer.id !== "dimensions").flatMap((layer) => layer.items),
    grid,
  );
  const laidOver = bounds.index(overlays, grid);
  return (window) => [
    ...drawn.culled(window),
    ...bounds.culled(labels(window), IDENTITY, window),
    ...laidOver.culled(window),
  ];
}

function layoutType(layout: ResolvedSheetLayout): SheetType {
  switch (layout.kind) {
    case "whole":
    case "image":
      return SheetType.ACTUAL;
    case "fit":
    case "tiled":
      return SheetType.forPaper(paperSize(layout.paper));
    default: {
      const unhandled: never = layout;
      throw new Error(`unhandled sheet layout ${String(unhandled)}`);
    }
  }
}

@injectable()
export class SheetComposer implements ISheetComposer {
  private readonly bounds: DrawBounds;

  constructor(
    @inject(SHEET_TYPEFACE) private readonly typeface: ISheetTypeface,
    @inject(PLAN_DRAWING) private readonly drawings: IPlanDrawing,
    @inject(SHEET_TILER) private readonly tiler: ISheetTiler,
  ) {
    this.bounds = new DrawBounds(typeface);
  }

  resolved(sheet: PlanSheet, layout: SheetLayout, selection: SheetSelection): ResolvedSheetLayout {
    if (layout.kind !== "image") return layout;
    const { pixelsPerStud } = layout;
    if (pixelsPerStud !== "auto") return { kind: "image", pixelsPerStud };
    const largest = Math.min(
      ...this.jobs(sheet, selection, SheetType.ACTUAL).map((job) => this.largestOneImage(job)),
    );
    return { kind: "image", pixelsPerStud: largest };
  }

  compose(sheet: PlanSheet, layout: SheetLayout, selection: SheetSelection): SheetDocument {
    const problems = sheetLayoutProblems(layout);
    if (problems.length > 0) throw new RangeError(problems.join(" "));
    const chosen = this.resolved(sheet, layout, selection);
    const jobs = this.jobs(sheet, selection, layoutType(chosen));
    let pageDigits = 1;
    for (;;) {
      const drafts = jobs.flatMap((job) => this.drafts(job, chosen, pageDigits));
      const needed = digitCount(drafts.length);
      const labelled = drafts.every(
        ({ footer }) => footer.kind !== "tile" || footer.plan.pageDigits >= needed,
      );
      if (labelled) return this.finished(sheetTitle(sheet, selection), drafts);
      pageDigits = needed;
    }
  }

  drawingPage(sheet: PlanSheet, selection: SheetSelection): SheetPage | null {
    const document = this.compose(
      sheet,
      { kind: "fit", paper: "a3", orientation: "auto" },
      selection,
    );
    for (const page of document.pages) {
      const drawing = page.items.find((item) => item.kind === "group" && item.role === "drawing");
      if (drawing?.kind !== "group") continue;
      const box = this.bounds.boxOf(drawing);
      if (box === null || box.width <= 0 || box.height <= 0) continue;
      const margin = DRAWING_MARGIN_MM;
      const widthMm = box.width + 2 * margin;
      const heightMm = box.height + 2 * margin;
      return {
        name: page.name,
        size: { widthMm, heightMm },
        items: [
          {
            kind: "rect",
            role: "page",
            paint: PAINTS.page,
            box: { x: 0, y: 0, width: widthMm, height: heightMm },
          },
          group("drawing", [drawing], translation(margin - box.x, margin - box.y)),
        ],
      };
    }
    return null;
  }

  private jobs(sheet: PlanSheet, selection: SheetSelection, type: SheetType): SheetJob[] {
    return areaViews(sheet, selection.area).map(
      (view, i) => new SheetJob(view, selection, type, this.typeface, i === 0),
    );
  }

  private drafts(job: SheetJob, chosen: ResolvedSheetLayout, pageDigits: number): PageDraft[] {
    switch (chosen.kind) {
      case "whole":
        return this.whole(job, 1, this.titleContent(job, 1, "drawn at 1:1", []));
      case "image":
        return this.whole(
          job,
          imageDenominator(chosen.pixelsPerStud),
          this.imageTitle(job, chosen.pixelsPerStud),
        );
      case "fit":
        return this.fitted(job, paperSize(chosen.paper), chosen.orientation);
      case "tiled":
        return this.tiled(
          job,
          paperSize(chosen.paper),
          chosen.orientation,
          chosen.denominator,
          chosen.overlapMm,
          pageDigits,
        );
      default: {
        const unhandled: never = chosen;
        throw new Error(`unhandled sheet layout ${String(unhandled)}`);
      }
    }
  }

  private imageTitle(job: SheetJob, pixelsPerStud: number): TitleContent {
    const denominator = imageDenominator(pixelsPerStud);
    return {
      ...this.titleContent(job, denominator, `drawn at ${pixelsPerStud} px per stud`, [], false),
      pixelsPerMm: IMAGE_PIXELS_PER_MM,
    };
  }

  private largestOneImage(job: SheetJob): number {
    const noted = job.layers.has("notes") && job.sheet.notes.length > 0;
    const unnoted = noted ? null : this.wholeSide(job, NO_NOTES);
    const extentAt = this.drawings.extents(job.sheet, job.layers, job.drawing);
    for (
      let pixelsPerStud = MAX_PIXELS_PER_STUD;
      pixelsPerStud > MIN_PIXELS_PER_STUD;
      pixelsPerStud--
    ) {
      const denominator = imageDenominator(pixelsPerStud);
      const side =
        unnoted ??
        this.wholeSide(
          job,
          drawnNotes(this.drawings.draw(job.sheet, denominator, job.layers, job.drawing)),
        );
      const extent = extentAt(denominator);
      const title = this.wholeTitle(job, extent, side, this.imageTitle(job, pixelsPerStud));
      if (fitsOneImage(this.wholeSize(extent, side, title))) return pixelsPerStud;
    }
    return MIN_PIXELS_PER_STUD;
  }

  private whole(job: SheetJob, denominator: number, titleContent: TitleContent): PageDraft[] {
    const drawing = this.drawings.draw(job.sheet, denominator, job.layers, job.drawing);
    const side = this.wholeSide(job, drawnNotes(drawing));
    const title = this.wholeTitle(job, drawing.extent, side, titleContent);
    const top = WHOLE_MARGIN_MM + title.height;
    const sideLeft = WHOLE_MARGIN_MM + drawing.extent.width + GAP_MM;
    const page: PageDraft = {
      job,
      name: "sheet",
      summary: titleContent.summary,
      size: this.wholeSize(drawing.extent, side, title),
      items: [],
      footer: { kind: "disclaimer" },
    };
    page.items.push(
      placed("title-block", title, [WHOLE_MARGIN_MM, WHOLE_MARGIN_MM]),
      placedDrawing(drawing, [WHOLE_MARGIN_MM, top]),
    );
    let y = top;
    for (const { role, block } of side.blocks) {
      page.items.push(placed(role, block, [sideLeft, y]));
      y += block.height + GAP_MM;
    }
    return [page];
  }

  private wholeSide(job: SheetJob, drawn: DrawnNotes): WholeSide {
    const legend = this.legend(job, [], drawn);
    const keyTable = this.keyTable(job, Number.POSITIVE_INFINITY);
    const key = keyTable.column(0, keyTable.rowCount, false);
    const width = Math.max(legend.width, keyTable.widthMm);
    const notes = [
      job.blocks.problemNotes(job.sheet.verdict, width, this.problemsTitle(job)),
      job.blocks.uncheckedNotes(job.sheet.verdict, width),
      job.blocks.leftOffNotes(drawn.leftOff, width),
    ].flatMap((block): SideBlock[] => (block === null ? [] : [{ role: "notes", block }]));
    const blocks: SideBlock[] = [
      { role: "key", block: key },
      { role: "legend", block: legend },
      ...notes,
    ];
    const height =
      blocks.reduce((sum, { block }) => sum + block.height, 0) + GAP_MM * (blocks.length - 1);
    return { blocks, width, height };
  }

  private wholeTitle(job: SheetJob, extent: Box, side: WholeSide, content: TitleContent): Block {
    return job.blocks.title(content, extent.width + GAP_MM + side.width);
  }

  private wholeSize(extent: Box, side: WholeSide, title: Block): PageSize {
    const bodyHeight = Math.max(extent.height, side.height);
    return {
      widthMm: 2 * WHOLE_MARGIN_MM + extent.width + GAP_MM + side.width,
      heightMm:
        WHOLE_MARGIN_MM +
        title.height +
        bodyHeight +
        GAP_MM +
        SMALL_MM +
        SMALL_MM * LINE_SPACING +
        WHOLE_MARGIN_MM,
    };
  }

  private fitted(job: SheetJob, paper: PaperSize, choice: Orientation | "auto"): PageDraft[] {
    const titleFor =
      (orientation: Orientation): TitleFor =>
      (denominator) =>
        this.titleContent(
          job,
          denominator,
          `drawn at ${scaleText(denominator)} to fit one ${paper.name} page (${orientation})`,
          [],
        );
    const extentAt = this.drawings.extents(job.sheet, job.layers, job.drawing);
    const drawnAt = this.sizedDrawings(job);
    const candidates: FitCandidate[] = orientationsFor(choice).flatMap((orientation) => {
      const page = paperPage(paper, orientation);
      const longest = this.legend(job, [], WITH_NOTES);
      const fitsBeside = this.fitsBeside(job, page, longest, titleFor(orientation));
      const most = fitsBeside ? undefined : this.keyPageSize(job, page);
      const legends = {
        withNotes: this.legend(job, [], WITH_NOTES, most),
        withoutNotes: this.legend(job, [], NO_NOTES, most),
      };
      const legendFor = (drawing: SheetDrawing): Legend =>
        drawnNotes(drawing).drawn ? legends.withNotes : legends.withoutNotes;
      return (fitsBeside ? ON_THE_PLANS_PAGE : ON_A_PAGE_AFTER).flatMap((arrangement) => {
        const areaOf = (legend: Block): Box =>
          this.bodyArea(job, page, legend, titleFor(orientation), arrangement);
        const largestWith = (legend: Block): FittedScale | null => {
          const area = areaOf(legend);
          if (!(area.height > 0)) return null;
          const withMargins = largestFittingScale((n) => fits(extentAt(n), area));
          let fitted = drawnAt(withMargins);
          for (const denominator of largerScales(withMargins)) {
            const larger = drawnAt(denominator);
            if (!fits(larger.drawn, area)) break;
            fitted = larger;
          }
          return { ...fitted, legend: legendFor(fitted.drawing) };
        };
        const withoutNotes = largestWith(legends.withoutNotes);
        const largest =
          withoutNotes !== null && withoutNotes.legend === legends.withoutNotes
            ? withoutNotes
            : largestWith(legends.withNotes);
        if (largest === null) return [];
        const showing = ({ drawing, legend }: FittedScale, shown: Box): FitCandidate => {
          const first = this.bodyPage(
            job,
            "sheet",
            page,
            legend,
            titleFor(orientation),
            drawing,
            {
              overlay: [],
              origin: [shown.x, shown.y],
              size: { widthMm: shown.width, heightMm: shown.height },
            },
            arrangement,
          );
          return {
            arrangement,
            page,
            denominator: drawing.denominator,
            keyed: this.withKey(job, page, first, drawnNotes(drawing)),
          };
        };
        const laidOutAt = (scale: FittedScale): FitCandidate[] => {
          const { drawing, drawn } = scale;
          const area = areaOf(scale.legend);
          const withMargins = fits(drawing.extent, area) ? [showing(scale, drawing.extent)] : [];
          const settled = withMargins.some(({ keyed }) => keyed.pages.length === 1);
          const trimmed =
            drawn.width < drawing.extent.width || drawn.height < drawing.extent.height;
          return !settled && trimmed && fits(drawn, area)
            ? [...withMargins, showing(scale, drawn)]
            : withMargins;
        };
        const fitting = laidOutAt(largest);
        const atLargest = fitting.length > 0 ? fitting : [showing(largest, largest.drawing.extent)];
        const smaller = nextScaleDown(largest.drawing.denominator);
        if (atLargest.some(({ keyed }) => keyed.keyPages <= 1) || smaller === null)
          return atLargest;
        const sized = drawnAt(smaller);
        return [...atLargest, ...laidOutAt({ ...sized, legend: legendFor(sized.drawing) })];
      });
    });
    const best = bestBy(candidates, (candidate) => candidate.denominator).denominator;
    const keptTogether = candidates.filter(
      (candidate) =>
        candidate.keyed.keyPages <= 1 && candidate.denominator <= best * MOST_SHRINK_FOR_THE_KEY,
    );
    const pool = keptTogether.length > 0 ? keptTogether : candidates;
    const largest = bestBy(pool, (candidate) => candidate.denominator).denominator;
    return bestBy(
      pool.filter((candidate) => candidate.denominator === largest),
      (candidate) =>
        candidate.keyed.pages.length + (candidate.arrangement === "legend-beside" ? 0 : 0.5),
    ).keyed.pages;
  }

  private sizedDrawings(job: SheetJob): (denominator: number) => SizedDrawing {
    const made = new Map<number, SizedDrawing>();
    return (denominator) => {
      const known = made.get(denominator);
      if (known) return known;
      const drawing = this.drawings.draw(job.sheet, denominator, job.layers, job.drawing);
      const items = drawing.layers.flatMap((layer) => layer.items);
      const drawn =
        this.bounds.boxOf(group("drawing", items, IDENTITY, drawing.extent)) ?? drawing.extent;
      const sized = { drawing, drawn };
      made.set(denominator, sized);
      return sized;
    };
  }

  private tiled(
    job: SheetJob,
    paper: PaperSize,
    choice: Orientation | "auto",
    denominator: number,
    overlapMm: number,
    pageDigits: number,
  ): PageDraft[] {
    const drawing = this.drawings.draw(job.sheet, denominator, job.layers, job.drawing);
    const best = bestBy(
      orientationsFor(choice).map((orientation) =>
        this.tileLayout(
          job,
          paperPage(paper, orientation),
          drawing.extent,
          overlapMm,
          denominator,
          pageDigits,
        ),
      ),
      (candidate) => candidate.grid.count,
    );
    const { grid, page, plan } = best;
    const single = grid.count === 1;
    const notes = drawnNotes(drawing);
    const extras: ReadonlyArray<LegendExtra> = single ? [] : ["tile", "registration", "seam"];
    const oneColumn = this.legend(job, extras, notes);
    const titleFor: TitleFor = (indexDenominator) =>
      this.titleContent(
        job,
        indexDenominator,
        single
          ? `drawn at ${scaleText(denominator)} on one ${paper.name} page (${page.orientation}); this index is at ${scaleText(indexDenominator)}`
          : `tiled at ${scaleText(denominator)} over ${plural(grid.count, "page", "pages")} of ${paper.name} (${page.orientation}) with a ${overlapMm} mm overlap; this index is at ${scaleText(indexDenominator)}`,
        single ? [] : [{ text: TILE_INSTRUCTIONS, bold: false }],
        false,
      );
    const fitsBeside = this.fitsBeside(job, page, oneColumn, titleFor);
    const arrangement: Arrangement = fitsBeside ? "legend-beside" : "legend-apart";
    const legend = fitsBeside
      ? oneColumn
      : this.legend(job, extras, notes, this.keyPageSize(job, page));
    const area = this.bodyArea(job, page, legend, titleFor, arrangement);
    const covered = grid.covered;
    const indexDenominator = largestFittingScale((n) =>
      fits(
        {
          x: 0,
          y: 0,
          width: (covered.width * denominator) / n,
          height: (covered.height * denominator) / n,
        },
        area,
      ),
    );
    const factor = denominator / indexDenominator;
    const index = this.drawings.draw(job.sheet, indexDenominator, job.indexLayers, job.drawing);
    const view: DrawingView = {
      overlay: this.tileIndex(job, grid, factor),
      origin: [covered.x * factor, covered.y * factor],
      size: { widthMm: covered.width * factor, heightMm: covered.height * factor },
    };
    const cover = this.bodyPage(job, "cover", page, legend, titleFor, index, view, arrangement);
    const { pages } = this.withKey(job, page, cover, notes);
    const labels = this.drawings.labeller(job.sheet, drawing.denominator, job.layers, job.drawing);
    const content = tileContent(this.bounds, drawing, labels, grid);
    for (let row = 0; row < grid.rows; row++) {
      for (let column = 0; column < grid.columns; column++) {
        pages.push(this.tilePage(job, page, drawing, content, grid, plan, column, row));
      }
    }
    return pages;
  }

  private tileLayout(
    job: SheetJob,
    page: PaperPage,
    extent: Box,
    overlapMm: number,
    denominator: number,
    pageDigits: number,
  ): TileLayout {
    let footerMm = 0;
    for (;;) {
      const window = {
        widthMm: page.content.width,
        heightMm: page.content.height - footerMm - GAP_MM / 2,
      };
      const grid = this.tiler.tile(extent, window, overlapMm);
      const digits = Math.max(pageDigits, digitCount(grid.count + 1));
      const plan = this.tileFooterPlan(job, page.size, grid, digits, denominator);
      if (plan.heightMm <= footerMm) return { page, grid, plan: { ...plan, heightMm: footerMm } };
      footerMm = plan.heightMm;
    }
  }

  private tileFooterPlan(
    job: SheetJob,
    size: PageSize,
    grid: TileGrid,
    pageDigits: number,
    denominator: number,
  ): TileFooterPlan {
    const page = widestPageLabel(pageDigits);
    const tiles = gridTiles(grid);
    const besideFits = (line: string, name: string): boolean =>
      this.typeface.widthMm(line, job.type.smallMm) <= this.besideWidthMm(job, size, name);
    const tileBeside = tiles.every(([column, row]) =>
      besideFits(tileLine(grid, column, row, page), grid.name(column, row)),
    );
    const joinsBeside = tiles.every(([column, row]) =>
      besideFits(joinsLine(grid, column, row), grid.name(column, row)),
    );
    const placement = { tileBeside, joinsBeside, pageDigits, heightMm: 0 };
    const belowMm = Math.max(
      ...tiles.map(
        ([column, row]) =>
          job.blocks.footerLines(
            this.tileFooterLines(job, grid, column, row, page, placement, denominator).below,
            size.widthMm - 2 * PAPER_MARGIN_MM,
          ).height,
      ),
    );
    return { ...placement, heightMm: job.tileNameRowMm + belowMm + job.mm(FOOTER_PAD_MM) };
  }

  private tileFooterLines(
    job: SheetJob,
    grid: TileGrid,
    column: number,
    row: number,
    page: string,
    plan: TileFooterPlan,
    denominator: number,
  ): TileFooterLines {
    const tile = tileLine(grid, column, row, page);
    const joins = joinsLine(grid, column, row);
    return {
      beside: [...(plan.tileBeside ? [tile] : []), ...(plan.joinsBeside ? [joins] : [])],
      below: [
        ...(plan.tileBeside ? [] : [tile]),
        ...(plan.joinsBeside ? [] : [joins]),
        `${job.title} · ${scaleText(denominator)}, ${PRINT_AT_100}${tileGridNote(job, denominator)}`,
        job.sheet.disclaimer,
        SHEET_CREDIT,
      ],
    };
  }

  private besideLeftMm(job: SheetJob, name: string): number {
    return (
      PAPER_MARGIN_MM + this.typeface.widthMm(name, job.type.titleMm) + job.mm(TILE_NAME_GAP_MM)
    );
  }

  private besideWidthMm(job: SheetJob, size: PageSize, name: string): number {
    const barLeft = size.widthMm - PAPER_MARGIN_MM - CHECK_BAR_MM;
    return barLeft - GAP_MM - this.besideLeftMm(job, name);
  }

  private fitsBeside(job: SheetJob, page: PaperPage, legend: Block, title: TitleFor): boolean {
    return legend.height <= this.bodyArea(job, page, legend, title).height + GAP_MM;
  }

  private bodyArea(
    job: SheetJob,
    page: PaperPage,
    legend: Block,
    title: TitleFor,
    arrangement: Arrangement = "legend-beside",
  ): Box {
    const titleHeight = Math.max(
      ...[LONGEST_SCALE, ...GRID_SCALES].map(
        (denominator) =>
          job.blocks.title(title(denominator), page.content.width, PAPER_COMMENT_LINES).height,
      ),
    );
    const { content } = page;
    const whole: Box = {
      x: content.x,
      y: content.y + titleHeight,
      width: content.width,
      height: content.height - titleHeight - job.footerMm - GAP_MM,
    };
    switch (arrangement) {
      case "legend-beside":
        return { ...whole, width: whole.width - legend.width - GAP_MM };
      case "legend-below":
        return { ...whole, height: whole.height - legend.height - GAP_MM };
      case "legend-apart":
        return whole;
      default: {
        const unhandled: never = arrangement;
        throw new Error(`unhandled legend arrangement ${String(unhandled)}`);
      }
    }
  }

  private bodyPage(
    job: SheetJob,
    name: string,
    page: PaperPage,
    legend: Legend,
    title: TitleFor,
    drawing: SheetDrawing,
    view: DrawingView,
    arrangement: Arrangement = "legend-beside",
  ): BodyPage {
    const area = this.bodyArea(job, page, legend, title, arrangement);
    const { content } = page;
    const titleContent = title(drawing.denominator);
    const draft: PageDraft = {
      job,
      name,
      summary: titleContent.summary,
      size: page.size,
      items: [],
      footer: { kind: "page", label: name },
    };
    const beside = arrangement === "legend-beside";
    const apart = arrangement === "legend-apart";
    const legendAt: Point = beside
      ? [content.x + content.width - legend.width, area.y]
      : [content.x, area.y + area.height + GAP_MM];
    draft.items.push(
      placed("title-block", job.blocks.title(titleContent, content.width, PAPER_COMMENT_LINES), [
        content.x,
        content.y,
      ]),
      placedDrawing(drawing, [area.x, area.y], view.origin, view.overlay),
      ...(apart ? [] : [placed("legend", legend, legendAt)]),
    );
    const drawnWidth = view.size.widthMm;
    const drawnHeight = view.size.heightMm;
    const bottom = area.y + area.height;
    const pageBottom = content.y + content.height - job.footerMm - GAP_MM;
    const besideDrawing: Box = {
      x: area.x + drawnWidth + GAP_MM,
      y: area.y,
      width: area.width - drawnWidth - GAP_MM,
      height: drawnHeight,
    };
    const belowDrawing: Box = {
      x: area.x,
      y: area.y + drawnHeight + GAP_MM,
      width: area.width,
      height: bottom - (area.y + drawnHeight + GAP_MM),
    };
    const byLegend: Box = beside
      ? {
          x: legendAt[0],
          y: area.y + legend.height + GAP_MM,
          width: legend.width,
          height: bottom - (area.y + legend.height + GAP_MM),
        }
      : {
          x: legendAt[0] + legend.width + GAP_MM,
          y: legendAt[1],
          width: content.width - legend.width - GAP_MM,
          height: pageBottom - legendAt[1],
        };
    const regions: KeyRegion[] = [besideDrawing, belowDrawing, ...(apart ? [] : [byLegend])].map(
      (box) => ({ page: draft, box }),
    );
    return {
      draft,
      regions,
      keyWidthMm: job.heights ? content.width : area.width,
      legendApart: apart ? legend : null,
    };
  }

  private keyTable(job: SheetJob, maxWidthMm: number): KeyTable {
    return job.heights
      ? new TableSchedule(this.typeface, job.sheet, job.heights, maxWidthMm, job.type)
      : new PlacementKey(this.typeface, job.keySheet, maxWidthMm, job.type, job.table !== null);
  }

  private problemsTitle(job: SheetJob): string {
    return job.table === null ? PLAN_PROBLEMS : TABLE_PROBLEMS;
  }

  private keyInOneRegion(
    job: SheetJob,
    first: BodyPage,
    regions: ReadonlyArray<KeyRegion>,
  ): KeyRegion[] | null {
    const natural = this.keyTable(job, first.keyWidthMm);
    for (let at = 0; at < regions.length; at++) {
      const region = regions[at];
      if (!region) continue;
      const key = job.heights ? natural : this.keyTable(job, region.box.width);
      const block = key.column(0, key.rowCount, false);
      if (key.widthMm > region.box.width || block.height > region.box.height) continue;
      region.page.items.push(placed("key", block, [region.box.x, region.box.y]));
      const used = block.height + GAP_MM;
      return [
        {
          page: region.page,
          box: { ...region.box, y: region.box.y + used, height: region.box.height - used },
        },
        ...regions.filter((_, other) => other !== at),
      ];
    }
    return null;
  }

  private flowingKey(job: SheetJob, first: BodyPage): KeyTable {
    const wide = this.keyTable(job, first.keyWidthMm);
    if (job.heights) return wide;
    const widths = first.regions
      .filter((region) => region.box.height >= MIN_KEY_ROWS * wide.rowHeightMm)
      .map((region) => region.box.width)
      .filter((width) => width < wide.widthMm)
      .toSorted((a, b) => a - b);
    for (const width of widths) {
      const narrow = this.keyTable(job, width);
      if (narrow.widthMm <= width) return narrow;
    }
    return wide;
  }

  private withKey(job: SheetJob, page: PaperPage, first: BodyPage, drawn: DrawnNotes): KeyedPages {
    const pages: PageDraft[] = [first.draft];
    const byLegend = this.legendApart(job, page, pages, first);
    const together = this.keyInOneRegion(job, first, [...first.regions, ...byLegend]);
    if (together !== null) {
      this.placeNotes(job, page, pages, together, drawn);
      return { pages, keyPages: 1 };
    }
    const flowing = this.flowingKey(job, first);
    const onFirst = this.flow(flowing, first.regions, 0, false);
    if (onFirst.next >= flowing.rowCount) {
      this.commit(onFirst.placements);
      this.placeNotes(job, page, pages, [...onFirst.left, ...byLegend], drawn);
      return { pages, keyPages: 1 };
    }
    const key = this.keyTable(job, page.content.width);
    let left: KeyRegion[] = [];
    let next = 0;
    while (next < key.rowCount) {
      const region = this.keyPage(job, pages, page, next === 0 ? "key" : "key, continued");
      const flowed = this.flow(key, [region], next, true);
      this.commit(flowed.placements);
      next = flowed.next;
      left = flowed.left;
    }
    this.placeNotes(job, page, pages, [...byLegend, ...left], drawn);
    return { pages, keyPages: pages.length };
  }

  private legendApart(
    job: SheetJob,
    page: PaperPage,
    pages: PageDraft[],
    { legendApart: legend }: BodyPage,
  ): ReadonlyArray<KeyRegion> {
    const regions: KeyRegion[] = [];
    for (let part = legend; part !== null; part = part.continued) {
      const label = part === legend ? "legend" : "legend, continued";
      const { page: draft, box } = this.keyPage(job, pages, page, label);
      draft.items.push(placed("legend", part, [box.x, box.y]));
      const left = part.width + GAP_MM;
      regions.push({ page: draft, box: { ...box, x: box.x + left, width: box.width - left } });
    }
    return regions;
  }

  private commit(placements: ReadonlyArray<KeyPlacement>): void {
    for (const { page, block, at } of placements) page.items.push(placed("key", block, at));
  }

  private flow(
    key: KeyTable,
    regions: ReadonlyArray<KeyRegion>,
    from: number,
    fresh: boolean,
  ): KeyFlow {
    const placements: KeyPlacement[] = [];
    const left: KeyRegion[] = [];
    const width = key.widthMm;
    const rowMm = key.rowHeightMm;
    let next = from;
    for (const region of regions) {
      const capacity = Math.floor(region.box.height / rowMm);
      const usable = fresh || (width <= region.box.width && capacity >= MIN_KEY_ROWS);
      if (next >= key.rowCount || !usable) {
        left.push(region);
        continue;
      }
      const columns = Math.max(1, Math.floor((region.box.width + GAP_MM) / (width + GAP_MM)));
      let tallest = 0;
      for (let column = 0; column < columns && next < key.rowCount; column++) {
        const continuing = next > 0;
        const to = columnEnd(key, next, next + capacity - (continuing ? CONTINUING_ROWS : 0));
        const block = key.column(next, to, continuing);
        placements.push({
          page: region.page,
          block,
          at: [region.box.x + column * (width + GAP_MM), region.box.y],
        });
        tallest = Math.max(tallest, block.height);
        next = to;
      }
      if (next >= key.rowCount) {
        const used = tallest + GAP_MM;
        left.push({
          page: region.page,
          box: { ...region.box, y: region.box.y + used, height: region.box.height - used },
        });
      }
    }
    return { placements, next, left };
  }

  private placeNotes(
    job: SheetJob,
    page: PaperPage,
    pages: PageDraft[],
    regions: KeyRegion[],
    drawn: DrawnNotes,
  ): void {
    const { verdict } = job.sheet;
    const problemsTitle = this.problemsTitle(job);
    const makers: ReadonlyArray<readonly [(widthMm: number) => Block | null, number]> = [
      [
        (widthMm) => job.blocks.problemNotes(verdict, widthMm, problemsTitle),
        job.blocks.problemNotesLeastWidth(verdict, problemsTitle),
      ],
      [
        (widthMm) => job.blocks.uncheckedNotes(verdict, widthMm),
        job.blocks.uncheckedNotesLeastWidth(verdict),
      ],
      [
        (widthMm) => job.blocks.leftOffNotes(drawn.leftOff, widthMm),
        job.blocks.leftOffNotesLeastWidth(drawn.leftOff),
      ],
    ];
    for (const [make, leastWidthMm] of makers) {
      if (make(page.content.width) === null) continue;
      let placedHere = false;
      for (let at = 0; at < regions.length && !placedHere; at++) {
        const region = regions[at];
        if (!region || region.box.width < leastWidthMm) continue;
        const block = make(region.box.width);
        if (block === null || block.height > region.box.height) continue;
        region.page.items.push(placed("notes", block, [region.box.x, region.box.y]));
        const used = block.height + GAP_MM;
        regions[at] = {
          page: region.page,
          box: { ...region.box, y: region.box.y + used, height: region.box.height - used },
        };
        placedHere = true;
      }
      if (placedHere) continue;
      const region = this.keyPage(job, pages, page, "notes");
      const block = make(region.box.width);
      if (block === null) continue;
      region.page.items.push(placed("notes", block, [region.box.x, region.box.y]));
      const used = block.height + GAP_MM;
      regions.push({
        page: region.page,
        box: { ...region.box, y: region.box.y + used, height: region.box.height - used },
      });
    }
    this.placeComment(job, page, pages, regions);
  }

  private placeComment(
    job: SheetJob,
    page: PaperPage,
    pages: PageDraft[],
    regions: ReadonlyArray<KeyRegion>,
  ): void {
    const { blocks } = job;
    let rest = blocks.commentRest(job.sheet, page.content.width);
    if (rest === "") return;
    const leastWidthMm = blocks.commentLeastWidth(rest);
    for (const { page: draft, box } of regions) {
      if (box.width < leastWidthMm) continue;
      const part = blocks.commentNotes(rest, box.width, box.height);
      if (part.rest !== "" || part.block.height > box.height) continue;
      draft.items.push(placed("notes", part.block, [box.x, box.y]));
      return;
    }
    while (rest !== "") {
      const { page: draft, box } = this.keyPage(job, pages, page, "notes");
      const part = blocks.commentNotes(rest, box.width, box.height);
      draft.items.push(placed("notes", part.block, [box.x, box.y]));
      rest = part.rest;
    }
  }

  private keyPage(job: SheetJob, pages: PageDraft[], page: PaperPage, label: string): KeyRegion {
    const draft: PageDraft = {
      job,
      name: `key-${pages.length}`,
      size: page.size,
      items: [],
      footer: { kind: "page", label },
    };
    pages.push(draft);
    const { content } = page;
    return {
      page: draft,
      box: {
        x: content.x,
        y: content.y,
        width: content.width,
        height: this.pageBodyMm(job, page),
      },
    };
  }

  private keyPageSize(job: SheetJob, page: PaperPage): PageSize {
    return { widthMm: page.content.width, heightMm: this.pageBodyMm(job, page) };
  }

  private pageBodyMm(job: SheetJob, page: PaperPage): number {
    return page.content.height - job.footerMm - GAP_MM;
  }

  private tileIndex(job: SheetJob, grid: TileGrid, factor: number): DrawItem[] {
    const items: DrawItem[] = [];
    const nameMm = this.tileNameMm(job, grid, factor);
    const style = textStyle(nameMm, { bold: true, anchor: "middle", halo: true });
    for (let row = 0; row < grid.rows; row++) {
      for (let column = 0; column < grid.columns; column++) {
        const cell = grid.cell(column, row);
        const box = {
          x: cell.x * factor,
          y: cell.y * factor,
          width: cell.width * factor,
          height: cell.height * factor,
        };
        items.push(
          { kind: "rect", role: "tile-cell", paint: PAINTS.tileCell, box },
          text(
            [box.x + box.width / 2, box.y + box.height / 2 + this.typeface.capHeightMm(nameMm) / 2],
            grid.name(column, row),
            style,
            "tile-cell",
          ),
        );
      }
    }
    return [group("tile-index", items)];
  }

  private tileNameMm(job: SheetJob, grid: TileGrid, factor: number): number {
    const { textMm } = job.type;
    const { above, below, margin } = this.bounds.textExtent(textStyle(textMm, { halo: true }));
    const smallest = gridTiles(grid).map(([column, row]) => {
      const cell = grid.cell(column, row);
      const width = this.typeface.widthMm(grid.name(column, row), textMm) + 2 * margin;
      return Math.min((cell.width * factor) / width, (cell.height * factor) / (above + below));
    });
    return textMm * smallest.reduce((least, fit) => Math.min(least, fit), 1);
  }

  private tilePage(
    job: SheetJob,
    page: PaperPage,
    drawing: SheetDrawing,
    content: (window: Box) => ReadonlyArray<DrawItem>,
    grid: TileGrid,
    plan: TileFooterPlan,
    column: number,
    row: number,
  ): PageDraft {
    const window = grid.window(column, row);
    const at: Point = [page.content.x, page.content.y];
    return {
      job,
      name: grid.name(column, row),
      size: page.size,
      items: [
        group("tile", content(window), translation(at[0] - window.x, at[1] - window.y), window),
        {
          kind: "rect",
          role: "frame",
          paint: PAINTS.frame,
          box: { x: at[0], y: at[1], width: window.width, height: window.height },
        },
      ],
      footer: { kind: "tile", grid, column, row, denominator: drawing.denominator, plan },
    };
  }

  private legend(
    job: SheetJob,
    extras: ReadonlyArray<LegendExtra>,
    notes: DrawnNotes,
    most?: PageSize,
  ): Legend {
    const layers = this.drawings
      .layersOf(job.keySheet, job.drawing.crop)
      .filter((layer) => job.layers.has(layer) && (layer !== "notes" || notes.drawn));
    const drawn = job.keySheet.placements.filter(({ rings }) => drawableRings(rings));
    const severities = new Set(drawn.map(({ issue }) => issue?.severity));
    const marks = (["error", "warning"] as const).filter((severity) => severities.has(severity));
    const all: ReadonlyArray<LegendExtra> = [...marks, ...extras];
    const { heights } = job;
    if (!heights || !layers.includes("tables")) {
      return job.blocks.legend(legendEntries(job.sheet, layers, all), most);
    }
    return job.blocks.legend(
      [
        ...legendEntries(
          job.sheet,
          layers.filter((layer) => layer !== "tables"),
          [],
        ),
        ...heightEntries(heights),
        ...legendEntries(job.sheet, [], all),
      ],
      most,
    );
  }

  private titleContent(
    job: SheetJob,
    denominator: number,
    scaleLine: string,
    extra: ReadonlyArray<TitleLine>,
    printNote = true,
  ): TitleContent {
    const { sheet, table } = job;
    const { room } = sheet;
    const roomText = finiteRect(room)
      ? `Room ${areaText(room.maxX - room.minX, room.maxZ - room.minZ)}`
      : "No room drawn";
    const event = eventText(sheet);
    const scale = `${scaleLine}${printNote ? `, ${PRINT_AT_100}` : ""}`;
    const about: ReadonlyArray<TitleLine> =
      table === null
        ? [
            {
              text: `${roomText} · ${plural(sheet.tables.length, "table", "tables")} · ${scale}`,
              bold: false,
              small: true,
            },
          ]
        : [
            { text: job.sheetTitle, bold: false, small: true },
            { text: tableLine(sheet, table), bold: false, small: true },
            { text: scale, bold: false, small: true },
          ];
    const summary = [
      ...(table === null ? [] : [job.title]),
      ...about.map((line) => line.text),
    ].join(" · ");
    return {
      name: job.title,
      summary,
      denominator,
      studGrid: drawsStudGrid(sheet, job.layers),
      lines: [
        ...(event === null ? [] : [{ text: event, bold: true }]),
        ...eventLines(sheet),
        ...about,
        ...extra.map((line) => ({ ...line, small: true })),
        { text: verdictText(sheet), bold: true },
        ...(table === null ? [{ text: partsListText(sheet), bold: false, small: true }] : []),
      ],
    };
  }

  private finished(title: string, drafts: ReadonlyArray<PageDraft>): SheetDocument {
    const jobSummaries = new Map<SheetJob, string>();
    for (const { job, summary } of drafts) {
      if (summary !== undefined && !jobSummaries.has(job)) jobSummaries.set(job, summary);
    }
    const severalSheets = new Set(drafts.map((draft) => draft.job)).size > 1;
    const pages: SheetPage[] = drafts.map((draft, i) => {
      const description = jobSummaries.get(draft.job);
      return {
        name: draft.name,
        ...(description === undefined ? {} : { description }),
        ...(severalSheets ? { sheet: draft.job.title } : {}),
        size: draft.size,
        items: [
          {
            kind: "rect",
            role: "page",
            paint: PAINTS.page,
            box: { x: 0, y: 0, width: draft.size.widthMm, height: draft.size.heightMm },
          },
          ...draft.items,
          ...this.footer(draft, i + 1, drafts.length),
        ],
      };
    });
    const summary = drafts.find((draft) => draft.summary !== undefined)?.summary;
    return { title, ...(summary === undefined ? {} : { description: summary }), pages };
  }

  private footer(draft: PageDraft, number: number, total: number): DrawItem[] {
    const { job } = draft;
    const { sheet } = job;
    const { widthMm, heightMm } = draft.size;
    const footer = draft.footer;
    switch (footer.kind) {
      case "disclaimer":
        return [
          text(
            [WHOLE_MARGIN_MM, heightMm - WHOLE_MARGIN_MM - SMALL_MM * LINE_SPACING],
            sheet.disclaimer,
            job.blocks.footerStyle,
            "footer",
          ),
          text(
            [WHOLE_MARGIN_MM, heightMm - WHOLE_MARGIN_MM],
            SHEET_CREDIT,
            job.blocks.footerStyle,
            "footer",
          ),
        ];
      case "page": {
        const width = widthMm - 2 * PAPER_MARGIN_MM;
        const block = job.blocks.footerLines(
          [
            `${job.title} · ${footer.label} · page ${number} of ${total}`,
            sheet.disclaimer,
            SHEET_CREDIT,
          ],
          width,
        );
        return [
          placed("footer", block, [PAPER_MARGIN_MM, heightMm - PAPER_MARGIN_MM - block.height]),
        ];
      }
      case "tile":
        return this.tileFooter(job, draft.size, footer, number, total);
      default: {
        const unhandled: never = footer;
        throw new Error(`unhandled footer ${String(unhandled)}`);
      }
    }
  }

  private tileFooter(
    job: SheetJob,
    size: PageSize,
    footer: Extract<FooterKind, { kind: "tile" }>,
    number: number,
    total: number,
  ): DrawItem[] {
    const { grid, column, row, denominator, plan } = footer;
    const { type } = job;
    const name = grid.name(column, row);
    const top = size.heightMm - PAPER_MARGIN_MM - plan.heightMm + job.mm(1);
    const left = this.besideLeftMm(job, name);
    const barLeft = size.widthMm - PAPER_MARGIN_MM - CHECK_BAR_MM;
    const lines = this.tileFooterLines(
      job,
      grid,
      column,
      row,
      pageLabel(number, total),
      plan,
      denominator,
    );
    const beside = job.blocks.footerLines(lines.beside, barLeft - GAP_MM - left);
    const below = job.blocks.footerLines(lines.below, size.widthMm - 2 * PAPER_MARGIN_MM);
    const tick = job.mm(CHECK_TICK_MM);
    const barY = top + type.smallMm * LINE_SPACING + tick;
    return [
      text(
        [PAPER_MARGIN_MM, top + type.titleMm],
        name,
        type.style(TITLE_MM, { bold: true }),
        "tile-name",
      ),
      placed("footer", beside, [left, top]),
      placed("footer", below, [PAPER_MARGIN_MM, top + job.tileNameRowMm]),
      group("check-bar", [
        {
          kind: "line",
          role: "check-bar",
          paint: PAINTS.dimension,
          from: [barLeft, barY],
          to: [barLeft + CHECK_BAR_MM, barY],
        },
        {
          kind: "line",
          role: "check-bar",
          paint: PAINTS.dimension,
          from: [barLeft, barY - tick],
          to: [barLeft, barY + tick],
        },
        {
          kind: "line",
          role: "check-bar",
          paint: PAINTS.dimension,
          from: [barLeft + CHECK_BAR_MM, barY - tick],
          to: [barLeft + CHECK_BAR_MM, barY + tick],
        },
      ]),
      text(
        [barLeft + CHECK_BAR_MM / 2, barY - tick - job.mm(0.5)],
        `this bar measures ${CHECK_BAR_MM} mm at 100%`,
        type.style(SMALL_MM, { anchor: "middle" }),
        "check-bar",
      ),
    ];
  }
}
