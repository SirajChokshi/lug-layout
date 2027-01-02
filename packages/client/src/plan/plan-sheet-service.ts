import {
  mmRectInWorld,
  NO_ROW,
  placementKeyText,
  regionOriginX,
  regionOriginZ,
  rectsOverlap,
  wallBounds,
  type LduRect,
  type OutlineRing,
  type PlanIssue,
  type PlanRegion,
  type TableTop,
} from "@brr/domain";
import type { EventRecordV2 } from "@brr/schema/world";
import { placementIssues } from "./issue-labels.ts";
import { shortTableTypes, tableShortText } from "./table-owned.ts";
import { inject, injectable } from "inversify";
import type { BillOfMaterials, IBomService, IBomSource } from "../bom/bom-service.ts";
import type { GlyphLayers, SheetColourPatch } from "../sheets/glyph-colours.ts";
import type { NextTask } from "../sheets/next-task.ts";
import { pdfPageProblems } from "../sheets/pdf-sheet-writer.ts";
import { ringsBounds } from "../sheets/plan-drawing.ts";
import type { ISheetComposer } from "../sheets/sheet-composer.ts";
import {
  pageFilePrefix,
  sheetFileBase,
  sheetSetFileBase,
  type ISheetWriter,
  type SheetDocument,
  type SheetFile,
  type SheetFormat,
  type SheetPage,
  type SheetRequest,
} from "../sheets/sheet-document.ts";
import { WHOLE_PLAN_SELECTION, type ISheetSets } from "../sheets/sheet-sets.ts";
import { plural } from "../sheets/sheet-blocks.ts";
import { buildSetupChecklist } from "./setup-checklist.ts";
import {
  findSetupChecklist,
  listSetupChecklists,
  saveSetupChecklist,
  setupChecklistId,
} from "./setup-checklist-store.ts";
import type { ISvgSheetWriter } from "../sheets/svg-sheet-writer.ts";
import type { IContributorRoster } from "../contributors/contributor-roster.ts";
import type { IEventDetails } from "../event/event-details.ts";
import {
  BOM_SERVICE,
  CONTRIBUTOR_ROSTER,
  EVENT_DETAILS,
  NEXT_TASK,
  PDF_SHEET_WRITER,
  PLAN_SERVICE,
  PNG_SHEET_WRITER,
  SHEET_COMPOSER,
  SVG_SHEET_WRITER,
  TRADEMARK_DISCLAIMER,
} from "../tokens.ts";
import type {
  PlanSheet,
  SheetEvent,
  SheetPartsList,
  SheetNote,
  SheetPlacement,
  SheetProblem,
  SheetTable,
  SheetVerdict,
} from "./plan-sheet.ts";
import { placementNumbers } from "./placement-numbers.ts";
import {
  followedPlanId,
  type IPlanService,
  type PlanPlacementsView,
  type PlanRowSegment,
} from "./plan-service.ts";
import { notMadeRows, notMadeText } from "./plan-coverage.ts";
import { buildableAsPlanned, planTally, waitingChecks } from "./plan-verdict.ts";

export function interleavedRows(
  rows: Pick<PlanPlacementsView, "minX" | "minY" | "minZ" | "maxX" | "maxY" | "maxZ">,
  models: ReadonlyArray<number>,
): ReadonlySet<number> {
  const found = new Set<number>();
  let near: number[] = [];
  for (const row of models.toSorted((a, b) => rows.minX(a) - rows.minX(b))) {
    near = near.filter((other) => rows.maxX(other) > rows.minX(row));
    for (const other of near) {
      const overlaps =
        rows.minZ(row) < rows.maxZ(other) &&
        rows.minZ(other) < rows.maxZ(row) &&
        rows.minY(row) < rows.maxY(other) &&
        rows.minY(other) < rows.maxY(row);
      if (overlaps) found.add(row).add(other);
    }
    near.push(row);
  }
  return found;
}

export interface PlanSheetShapes {
  partsOf(segment: PlanRowSegment, source: number): number;
  roadwayOf(model: number): ReadonlyArray<LduRect>;
  coloursOf(model: number, layers: GlyphLayers): ReadonlyArray<SheetColourPatch>;
  trackOutlineOf(piece: number): ReadonlyArray<OutlineRing>;
  trackNameOf(piece: number): string;
  trackRuns(pieces: ReadonlyArray<number>): Int32Array;
  readonly crossingRamps: ReadonlyArray<ReadonlyArray<OutlineRing>>;
}

export interface SetupTrain {
  readonly name: string;
  readonly vehicles: number;
  readonly box: LduRect;
}

export interface IPlanSheetSource extends IBomSource {
  settlePlanChecks(): void;
  setupTrains?(planId: string): ReadonlyArray<SetupTrain>;
  planSheetShapes(): PlanSheetShapes;
  planSheetNotes(): ReadonlyArray<SheetNote>;
  worldName(): string;
  exportName(): string;
}

export interface ISheetDownloadSource extends IPlanSheetSource {
  inOpenWorld<T>(read: () => Promise<T>): Promise<T>;
}

interface BuiltSheet {
  readonly sheet: PlanSheet;
  readonly owner: string;
}

export type SheetDownload =
  | { readonly ok: true; readonly file: SheetFile }
  | { readonly ok: false; readonly refused: ReadonlyArray<string> };

export interface IPlanSheetService {
  saveSetupChecklist(
    source: IPlanSheetSource,
    worldId: string,
    planId: string,
    sheetSets: Pick<ISheetSets, "sets">,
  ): Promise<string>;
  printable(source: IPlanSheetSource, planId: string, partsList: BillOfMaterials): string;
  download(
    source: ISheetDownloadSource,
    planId: string,
    request: SheetRequest,
  ): Promise<SheetDownload>;
  downloadAll(
    source: ISheetDownloadSource,
    planId: string,
    requests: ReadonlyArray<SheetRequest>,
    format: SheetFormat,
  ): Promise<SheetDownload>;
}

function boxRings(rows: PlanPlacementsView, row: number): ReadonlyArray<OutlineRing> {
  const minX = rows.minX(row);
  const minZ = rows.minZ(row);
  const maxX = rows.maxX(row);
  const maxZ = rows.maxZ(row);
  return [
    [
      [minX, minZ],
      [maxX, minZ],
      [maxX, maxZ],
      [minX, maxZ],
    ],
  ];
}

function sheetEvent(event: EventRecordV2 | null): SheetEvent | null {
  if (event === null) return null;
  const { title, author, club, venue, startDate, endDate, comment } = event;
  return {
    title: title ?? null,
    author: author ?? null,
    club: club ?? null,
    event: event.event ?? null,
    venue: venue ?? null,
    startDate: startDate ?? null,
    endDate: endDate ?? null,
    comment: comment ?? null,
  };
}

function escapedForPattern(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

interface SheetName {
  readonly label: string;
  readonly plain: string;
  readonly onSheet: string;
}

const NOT_FOLLOWED_BY_A_LETTER_OR_DIGIT = "(?![\\p{L}\\p{N}])";
const TRACK_POINT_LEAD =
  /^(Open end of |Dead-end siding of |Two ends of |\d+ ends of |Reversing loop through |Powered and unpowered rails in one loop through |)/u;

function listNames(names: ReadonlyArray<string>): string {
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function onSheetNames(
  issue: PlanIssue,
  sheetNameOf: ReadonlyMap<string, SheetName>,
  trackNameOf: ReadonlyMap<string, SheetName>,
): string {
  if (
    issue.rule === "trackOpenEnd" ||
    issue.rule === "trackJoin" ||
    issue.rule === "trackReversing" ||
    issue.rule === "trackMixedPower"
  ) {
    const lead = TRACK_POINT_LEAD.exec(issue.message)?.[0] ?? "";
    const first = issue.placements[0];
    const firstName =
      first === undefined ? undefined : trackNameOf.get(placementKeyText(first))?.plain;
    const namesFirstOwnerOnly =
      issue.rule === "trackReversing" &&
      firstName !== undefined &&
      new RegExp(`^${escapedForPattern(firstName)} \\(\\d+ pieces?\\)`, "u").test(
        issue.message.slice(lead.length),
      );
    const keys =
      issue.message.startsWith("Two ends of ") || namesFirstOwnerOnly
        ? issue.placements.slice(0, 1)
        : issue.placements;
    const entries = keys.map((key) => trackNameOf.get(placementKeyText(key)));
    if (
      entries.length > 0 &&
      entries.every((entry) => entry !== undefined) &&
      keys.some((key) => sheetNameOf.has(placementKeyText(key)))
    ) {
      const plain = listNames(entries.map((entry) => entry.plain));
      if (issue.message.startsWith(plain, lead.length)) {
        return `${lead}${listNames(entries.map((entry) => entry.onSheet))}${issue.message.slice(lead.length + plain.length)}`;
      }
    }
  }
  const onSheet = new Map(
    issue.placements.flatMap((key) => {
      const name = sheetNameOf.get(placementKeyText(key));
      return name ? [[name.label, name.onSheet] as const] : [];
    }),
  );
  if (onSheet.size === 0) return issue.message;
  const labels = [...onSheet.keys()].toSorted((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?:${labels.map(escapedForPattern).join("|")})${NOT_FOLLOWED_BY_A_LETTER_OR_DIGIT}`,
    "gu",
  );
  return issue.message.replaceAll(pattern, (label) => onSheet.get(label) ?? label);
}

function sheetProblems(
  issues: ReadonlyArray<PlanIssue>,
  placementOf: ReadonlyMap<string, SheetPlacement>,
  sheetNameOf: ReadonlyMap<string, SheetName>,
  trackNameOf: ReadonlyMap<string, SheetName>,
): ReadonlyArray<SheetProblem> {
  return issues
    .filter((issue) => issue.rule !== "unchecked")
    .map((issue) => ({
      severity: issue.severity,
      message: onSheetNames(issue, sheetNameOf, trackNameOf),
      placements: issue.placements.flatMap((key) => placementOf.get(placementKeyText(key)) ?? []),
    }));
}

function shortfallProblems(shortfalls: ReadonlyArray<string>): ReadonlyArray<SheetProblem> {
  return shortfalls.map((shortfall) => ({
    severity: "warning",
    message: `Tables owned: ${shortfall}`,
    placements: [],
  }));
}

function sheetPartsList(planId: string, bom: BillOfMaterials): SheetPartsList {
  if (bom.scope.kind !== "plan" || bom.scope.planId !== planId) {
    throw new Error(`plan ${planId}'s sheet was given another scope's parts list`);
  }
  return {
    placements: bom.placements - bom.vehicles,
    vehicles: bom.vehicles,
    parts: bom.listed.parts,
    lines: bom.listed.lines,
    uncounted: bom.notCounted.length,
  };
}

function ringsOf(
  shapes: PlanSheetShapes,
  rows: PlanPlacementsView,
  row: number,
): ReadonlyArray<OutlineRing> {
  const segment = rows.segmentOf(row);
  switch (segment) {
    case "model":
      return boxRings(rows, row);
    case "track":
      return shapes.trackOutlineOf(rows.sourceOf(row));
    default: {
      const unhandled: never = segment;
      throw new Error(`unhandled plan segment ${String(unhandled)}`);
    }
  }
}

function nameOf(shapes: PlanSheetShapes, rows: PlanPlacementsView, row: number): string {
  const segment = rows.segmentOf(row);
  switch (segment) {
    case "model":
      return rows.nameOf(row);
    case "track":
      return shapes.trackNameOf(rows.sourceOf(row));
    default: {
      const unhandled: never = segment;
      throw new Error(`unhandled plan segment ${String(unhandled)}`);
    }
  }
}

@injectable()
export class PlanSheetService implements IPlanSheetService {
  constructor(
    @inject(PLAN_SERVICE) private readonly plans: IPlanService,
    @inject(TRADEMARK_DISCLAIMER) private readonly disclaimer: string,
    @inject(SHEET_COMPOSER) private readonly composer: ISheetComposer,
    @inject(SVG_SHEET_WRITER) private readonly svg: ISvgSheetWriter,
    @inject(PDF_SHEET_WRITER) private readonly pdf: ISheetWriter,
    @inject(PNG_SHEET_WRITER) private readonly png: ISheetWriter,
    @inject(BOM_SERVICE) private readonly boms: IBomService,
    @inject(EVENT_DETAILS) private readonly events: IEventDetails,
    @inject(NEXT_TASK) private readonly nextTask: NextTask,
    @inject(CONTRIBUTOR_ROSTER) private readonly roster: Pick<IContributorRoster, "contributor">,
  ) {}

  private sheetTable(region: PlanRegion, table: TableTop): SheetTable {
    const owner = region.footprint.tables.find(({ id }) => id === table.id)?.owner;
    const builder = owner === undefined ? undefined : this.roster.contributor(owner);
    return builder ? { ...table, broughtBy: builder.name } : table;
  }

  printable(source: IPlanSheetSource, planId: string, partsList: BillOfMaterials): string {
    const sheet = this.sheetOf(source, planId, this.checked(planId) ? partsList : null);
    const { pages, description } = this.composer.compose(
      sheet,
      { kind: "whole" },
      WHOLE_PLAN_SELECTION,
    );
    const [page] = pages;
    if (!page) throw new Error("a whole sheet has one page");
    return this.svg.pageSvg(page, {
      title: sheet.name,
      ...(description === undefined ? {} : { description }),
    });
  }

  async saveSetupChecklist(
    source: IPlanSheetSource,
    worldId: string,
    planId: string,
    sheetSets: Pick<ISheetSets, "sets">,
  ): Promise<string> {
    const world = source.bomWorld();
    let moved = false;
    const unfollow = this.plans.onRenamed((renames) => {
      if (followedPlanId(planId, renames) !== planId) moved = true;
    });
    const unchanged = (version = this.plans.version()): void => {
      if (moved || source.bomWorld() !== world || this.plans.version() !== version) {
        throw new Error("The plan changed while the checklist was being saved. Open it again.");
      }
    };
    try {
      const { sheet, unloaded, leftOut, trains, sets, version } = await this.plans.settle(() => {
        unchanged();
        source.settlePlanChecks();
        return {
          sheet: this.sheetOf(source, planId, null),
          unloaded: this.plans.unloadedCount(planId),
          leftOut: this.plans.leftOutCount(planId),
          trains: source.setupTrains?.(planId) ?? [],
          sets: sheetSets.sets(planId),
          version: this.plans.version(),
        };
      });
      const missing = [
        ...(unloaded > 0
          ? [
              `${plural(unloaded, "placement", "placements")} hadn't loaded when this checklist was saved.`,
            ]
          : []),
        ...(leftOut > 0
          ? [
              `${plural(leftOut, "placement", "placements")} ${leftOut === 1 ? "is" : "are"} left out of this plan.`,
            ]
          : []),
      ];
      const id = setupChecklistId(worldId, sheet.name);
      const previous = findSetupChecklist(
        await listSetupChecklists(),
        worldId,
        { id: planId, name: sheet.name },
        this.plans.plans(),
      );
      const checklist = await buildSetupChecklist(
        { id, worldId, planId },
        source.worldName(),
        sheet,
        trains,
        sets,
        missing,
        { composer: this.composer, svg: this.svg, nextTask: this.nextTask },
      );
      unchanged(version);
      await saveSetupChecklist(checklist, previous?.id ?? id);
      return id;
    } finally {
      unfollow();
    }
  }

  async download(
    source: ISheetDownloadSource,
    planId: string,
    request: SheetRequest,
  ): Promise<SheetDownload> {
    const { sheet, owner } = await this.builtSheet(source, planId);
    await this.nextTask();
    const layout = this.composer.resolved(sheet, request.layout, request.selection);
    await this.nextTask();
    const document = this.composer.compose(sheet, layout, request.selection);
    const refused = request.format === "pdf" ? pdfPageProblems(document.pages, null) : [];
    if (refused.length > 0) return { ok: false, refused };
    await this.nextTask();
    const base = sheetFileBase(owner, sheet.name, request.selection.name, layout);
    return { ok: true, file: await this.writer(request.format).write(document, base) };
  }

  async downloadAll(
    source: ISheetDownloadSource,
    planId: string,
    requests: ReadonlyArray<SheetRequest>,
    format: SheetFormat,
  ): Promise<SheetDownload> {
    const { sheet, owner } = await this.builtSheet(source, planId);
    const composed: { readonly request: SheetRequest; readonly pages: readonly SheetPage[] }[] = [];
    for (const request of requests) {
      await this.nextTask();
      composed.push({
        request,
        pages: this.composer.compose(sheet, request.layout, request.selection).pages,
      });
    }
    const refused =
      format === "pdf"
        ? composed.flatMap(({ request, pages }) =>
            pdfPageProblems(pages, requests.length > 1 ? request.selection.name : null),
          )
        : [];
    if (refused.length > 0) return { ok: false, refused };
    await this.nextTask();
    const document: SheetDocument = {
      title: sheet.name,
      pages: composed.flatMap(({ request, pages }) =>
        pages.map((page) => ({
          ...page,
          name: `${pageFilePrefix(request.selection.name)}-${page.name}`,
        })),
      ),
    };
    const file = await this.writer(format).write(document, sheetSetFileBase(owner, sheet.name));
    return { ok: true, file };
  }

  private writer(format: SheetFormat): ISheetWriter {
    switch (format) {
      case "svg":
        return this.svg;
      case "pdf":
        return this.pdf;
      case "png":
        return this.png;
      default: {
        const unhandled: never = format;
        throw new Error(`unhandled sheet format ${String(unhandled)}`);
      }
    }
  }

  private checked(planId: string): boolean {
    return !this.plans.issues(planId).some((issue) => issue.rule === "unchecked");
  }

  private async builtSheet(source: ISheetDownloadSource, planId: string): Promise<BuiltSheet> {
    let replaced = false;
    const stop = this.plans.onRenamed((renames) => {
      replaced ||= renames.opened;
    });
    const sameWorld = (): void => {
      if (replaced) throw new Error("another world was opened, so the sheet wasn't downloaded");
    };
    try {
      return await source.inOpenWorld(async () => {
        sameWorld();
        const partsList = this.checked(planId)
          ? await this.boms.billOfMaterials(source, { kind: "plan", planId })
          : null;
        return this.plans.settle(() => {
          sameWorld();
          source.settlePlanChecks();
          return { sheet: this.sheetOf(source, planId, partsList), owner: source.exportName() };
        });
      });
    } finally {
      stop();
    }
  }

  private sheetOf(
    source: IPlanSheetSource,
    planId: string,
    partsList: BillOfMaterials | null,
  ): PlanSheet {
    const plans = this.plans;
    const region = plans.plans().find((plan) => plan.id === planId);
    if (!region) throw new Error(`no plan ${planId}`);
    const view = plans.regionView(planId);
    const walls = wallBounds(region);
    const shapes = source.planSheetShapes();
    const issues = this.issuesToPrint(planId);
    const unchecked = issues.find((issue) => issue.rule === "unchecked")?.message ?? null;
    const marked = placementIssues(issues, placementKeyText);
    const rows = plans.placements();
    const placements: SheetPlacement[] = [];
    const roadway: LduRect[] = [];
    const listed: number[] = [];
    for (let row = rows.first(); row !== NO_ROW; row = rows.next(row)) {
      if (plans.contains(planId, row)) listed.push(row);
    }
    const listedTrack = listed.filter((row) => rows.segmentOf(row) === "track");
    const runs = shapes.trackRuns(listedTrack.map((row) => rows.sourceOf(row)));
    const runOfRow = new Map(listedTrack.map((row, i) => [row, runs[i] ?? i]));
    const numbers = placementNumbers(
      listed.map((row) => {
        const segment = rows.segmentOf(row);
        return {
          segment,
          name: `${rows.refOf(row)}\u0000${rows.nameOf(row)}`,
          run: runOfRow.get(row) ?? NO_ROW,
          box: {
            minX: rows.minX(row),
            minZ: rows.minZ(row),
            maxX: rows.maxX(row),
            maxZ: rows.maxZ(row),
          },
        };
      }),
    );
    const placementOf = new Map<string, SheetPlacement>();
    const sheetNameOf = new Map<string, SheetName>();
    const underRows = plans.tablesUnder(planId, listed);
    const interleaved = interleavedRows(
      rows,
      listed.filter((row) => rows.segmentOf(row) === "model"),
    );
    listed.forEach((row, i) => {
      const segment = rows.segmentOf(row);
      const id = rows.sourceOf(row);
      const number = numbers[i] ?? i + 1;
      const name = nameOf(shapes, rows, row);
      sheetNameOf.set(placementKeyText(rows.keyOf(row)), {
        label: plans.locatedLabel(row, planId),
        plain: rows.plainLabelOf(row),
        onSheet: `${number} · ${name}`,
      });
      const colours =
        segment === "model" ? shapes.coloursOf(id, interleaved.has(row) ? "by-height" : "one") : [];
      const tablesUnder = underRows[i] ?? [];
      const placement: SheetPlacement = {
        identity: JSON.stringify([
          segment,
          rows.refOf(row),
          rows.minX(row),
          rows.minY(row),
          rows.minZ(row),
          rows.maxX(row),
          rows.maxY(row),
          rows.maxZ(row),
        ]),
        number,
        name,
        label: plans.locatedLabel(row, planId),
        parts: shapes.partsOf(segment, id),
        segment,
        rings: ringsOf(shapes, rows, row),
        top: rows.maxY(row),
        colours,
        issue: marked.get(placementKeyText(rows.keyOf(row))) ?? null,
        ...(tablesUnder.length > 1 ? { acrossTables: tablesUnder } : {}),
      };
      placements.push(placement);
      placementOf.set(placementKeyText(rows.keyOf(row)), placement);
      if (segment === "model" && colours.length === 0) roadway.push(...shapes.roadwayOf(id));
    });
    const shortfalls = shortTableTypes(region, plans.tableTypes()).map(tableShortText);
    const trackNameOf = new Map(sheetNameOf);
    for (let row = rows.first(); row !== NO_ROW; row = rows.next(row)) {
      const key = placementKeyText(rows.keyOf(row));
      if (!trackNameOf.has(key)) {
        const plain = rows.plainLabelOf(row);
        trackNameOf.set(key, { label: plain, plain, onSheet: plain });
      }
    }
    return {
      name: region.name,
      event: sheetEvent(this.events.event()),
      originX: regionOriginX(region),
      originZ: regionOriginZ(region),
      room: walls,
      rooms: region.footprint.rooms.map(({ rect }) => mmRectInWorld(region, rect)),
      tables: view.tables.map((table) => this.sheetTable(region, table)),
      obstacles: region.footprint.obstacles.map(({ name, rect, kind }) => ({
        name,
        rect: mmRectInWorld(region, rect),
        kind,
      })),
      aisles: region.footprint.aisles.map(({ name, rect, side }) => ({
        name,
        rect: mmRectInWorld(region, rect),
        side,
      })),
      roadway,
      ramps: shapes.crossingRamps.filter((ramp) => rectsOverlap(ringsBounds(ramp), view.room)),
      placements,
      notes: source.planSheetNotes(),
      partsList: partsList === null ? null : sheetPartsList(planId, partsList),
      verdict: this.verdictOf(planId, unchecked, plans.issues(planId).length - issues.length, [
        ...sheetProblems(issues, placementOf, sheetNameOf, trackNameOf),
        ...shortfallProblems(shortfalls),
      ]),
      tableShortfalls: shortfalls,
      disclaimer: this.disclaimer,
    };
  }

  private issuesToPrint(planId: string): ReadonlyArray<PlanIssue> {
    const issues = this.plans.issues(planId);
    return this.plans.contents(planId)?.trainsBeingChecked === true
      ? issues.filter((issue) => issue.rule !== "trainClearance" || issue.placements.length > 0)
      : issues;
  }

  private verdictOf(
    planId: string,
    unchecked: string | null,
    statusLines: number,
    problems: ReadonlyArray<SheetProblem>,
  ): SheetVerdict {
    const plans = this.plans;
    const tally = planTally(plans, planId);
    return {
      buildable: buildableAsPlanned(plans, planId),
      issues: { ...tally, warnings: tally.warnings - statusLines },
      unmeasured: plans.unmeasuredCount(planId),
      waitingChecks: waitingChecks(plans.contents(planId)),
      notChecked: notMadeRows(plans.contents(planId)).map(notMadeText),
      unchecked,
      problems,
    };
  }
}
