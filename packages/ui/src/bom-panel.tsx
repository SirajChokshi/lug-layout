import {
  MAIN_COLOR,
  UNCOUNTED_WHY_TEXT,
  type IContributorRoster,
  colourLabel,
  partLabel,
  type BillOfMaterials,
  type BomScope,
  type CatalogBom,
  type StickerFold,
  type IBomService,
  type IBomSource,
  type IPaletteThumbnails,
  type IPlanService,
  type IOwnedParts,
  leftOutKey,
  type LeftOutLine,
  type PartNames,
  type PlacementRegion,
  type PlanRegion,
  type UnmappedLine,
  type UnloadedLine,
} from "@brr/client";
import { useEffect, useMemo, useState } from "react";
import { useActivePlan, usePlanVersion } from "./use-plan-version.ts";
import { BomTables } from "./bom-tables.tsx";
import { InspectorSection } from "./inspector-section.tsx";
import { OwnVsBuy } from "./own-vs-buy.tsx";
import { PartsListDownloads } from "./parts-list-downloads.tsx";
import { PlanCheckRows, type CheckedRule } from "./plan-checks.tsx";
import { ShoppingLines } from "./shopping-list.tsx";
import { useRoster } from "./builders.tsx";
import {
  MemberOverview,
  MemberSwatch,
  memberColor,
  memberName,
  openMemberSheets,
} from "./member-sheets.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const PARTS_LIST_FLAGS: ReadonlyArray<CheckedRule> = ["trackMixedPower"];

interface BomPanelProps {
  readonly service: IBomService;
  readonly ownedParts: IOwnedParts;
  readonly roster: IContributorRoster;
  readonly source: IBomSource;
  readonly region?: PlacementRegion | null;
  readonly selectionLabel: string | null;
  readonly plans: IPlanService | null;
  readonly thumbnails: IPaletteThumbnails | null;
  readonly defaultOpen?: boolean;
}

const REGION_FIELDS = ["minX", "minZ", "maxX", "maxZ"] as const;
type RegionField = (typeof REGION_FIELDS)[number];
type RegionDraft = Record<RegionField, string>;

function draftOf(region: PlacementRegion | null): RegionDraft {
  return {
    minX: String(region?.minX ?? 0),
    minZ: String(region?.minZ ?? 0),
    maxX: String(region?.maxX ?? 0),
    maxZ: String(region?.maxZ ?? 0),
  };
}

function regionOf(draft: RegionDraft): PlacementRegion | string {
  const [minX, minZ, maxX, maxZ] = REGION_FIELDS.map((field) => Number(draft[field]));
  if (
    minX === undefined ||
    minZ === undefined ||
    maxX === undefined ||
    maxZ === undefined ||
    ![minX, minZ, maxX, maxZ].every(Number.isInteger) ||
    minX >= maxX ||
    minZ >= maxZ
  ) {
    return "Region bounds must be integer LDU with min < max on both axes";
  }
  return { minX, minZ, maxX, maxZ };
}

function counted(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function quantityOf(lines: ReadonlyArray<{ readonly quantity: number }>): number {
  let quantity = 0;
  for (const line of lines) quantity += line.quantity;
  return quantity;
}

function placementsText(bom: BillOfMaterials): string {
  const placed = counted(
    bom.placements - bom.vehicles,
    "model or track piece",
    "models and track pieces",
  );
  return bom.vehicles === 0
    ? placed
    : `${placed}, ${counted(bom.vehicles, "rail vehicle", "rail vehicles")}`;
}

function foldReduction({ stickers, sheets }: StickerFold): number {
  return stickers - sheets;
}

function onSheetsText({ stickers, sheets }: StickerFold): string {
  return `${counted(stickers, "sticker", "stickers")} on ${counted(sheets, "sheet", "sheets")}`;
}

function toGetText(bom: BillOfMaterials): string {
  const toGet =
    quantityOf(bom.rebrickable.lines) +
    quantityOf(bom.rebrickable.unmapped) +
    quantityOf(bom.rebrickable.custom) +
    quantityOf(bom.rebrickable.thirdParty);
  const fewer = foldReduction(bom.rebrickable.folded);
  const changes: string[] = [];
  if (bom.splitParts > 0) {
    changes.push(
      `${integer.format(bom.splitParts)} more for the ${counted(bom.splitAssemblies, "assembly counted as the parts it's sold as", "assemblies counted as the parts they're sold as")}`,
    );
  }
  const { pieces, parts } = bom.soldAssembled;
  if (parts > 0) {
    changes.push(
      `${integer.format(pieces - parts)} fewer for the ${integer.format(pieces)} pieces sold assembled as ${counted(parts, "part", "parts")}`,
    );
  }
  if (fewer > 0) {
    const copied = bom.rebrickable.lines.some((line) => line.stickerSheet && line.quantity > 1);
    changes.push(
      `${integer.format(fewer)} fewer for the ${onSheetsText(bom.rebrickable.folded)}, each sheet counted once${copied ? " per copy of its model" : ""}`,
    );
  }
  const total = integer.format(toGet);
  const placed = `the ${integer.format(bom.parts)} placed`;
  if (changes.length === 0) return `${total}, as placed`;
  if (changes.length === 1) return `${total}: ${placed} and ${changes[0] ?? ""}`;
  return `${total}: ${placed}, ${changes.slice(0, -1).join(", ")}, and ${changes.at(-1) ?? ""}`;
}

function foldDifferenceText(catalog: CatalogBom, basis: StickerFold): string | null {
  const difference = foldReduction(catalog.folded) - foldReduction(basis);
  if (difference === 0 || catalog.folded.stickers === 0) return null;
  const fewerOrMore = difference > 0 ? "fewer" : "more";
  const { stickers, sheets } = catalog.folded;
  return `it counts ${counted(stickers, "sticker", "stickers")} as ${counted(sheets, "sheet", "sheets")}, ${integer.format(Math.abs(difference))} ${fewerOrMore} than Parts to get`;
}

function soldWholeText(soldWhole: number): string | null {
  if (soldWhole === 0) return null;
  if (soldWhole > 0) {
    return `it counts each assembly BrickLink sells whole as one, ${integer.format(soldWhole)} fewer than Parts to get`;
  }
  return `it lists piece by piece what BrickLink doesn't sell assembled, ${integer.format(-soldWhole)} more than Parts to get`;
}

interface LeftOut {
  readonly count: number;
  readonly one: string;
  readonly many: string;
}

function listed(clauses: ReadonlyArray<string>): string {
  const last = clauses.at(-1) ?? "";
  return clauses.length < 2 ? last : `${clauses.slice(0, -1).join(", ")} and ${last}`;
}

function leftOutText(reasons: ReadonlyArray<LeftOut>): string | null {
  const given = reasons.filter((reason) => reason.count > 0);
  if (given.length === 0) return null;
  const clauses = given.map((reason, index) => {
    const verb = reason.count === 1 ? reason.one : reason.many;
    return index === 0
      ? `${counted(reason.count, "part", "parts")} ${verb}`
      : `${integer.format(reason.count)} ${verb}`;
  });
  const total = given.reduce((sum, reason) => sum + reason.count, 0);
  const which = given.length > 1 ? integer.format(total) : total === 1 ? "it" : "them";
  return `${listed(clauses)}, so the file leaves ${which} out`;
}

function catalogText(
  catalog: CatalogBom,
  name: string,
  basis: StickerFold,
  soldWhole: number,
): string {
  const parts = quantityOf(catalog.lines);
  const keywordOnly = quantityOf(catalog.lines.filter((line) => line.fromKeywordOnly));
  const notes: string[] = [];
  const leftOut = leftOutText([
    { count: quantityOf(catalog.unmapped), one: `has no ${name} id`, many: `have no ${name} id` },
    { count: quantityOf(catalog.custom), one: "is custom", many: "are custom" },
    { count: quantityOf(catalog.thirdParty), one: "is third-party", many: "are third-party" },
  ]);
  if (leftOut !== null) notes.push(leftOut);
  const folding = foldDifferenceText(catalog, basis);
  if (folding !== null) notes.push(folding);
  const whole = soldWholeText(soldWhole);
  if (whole !== null) notes.push(whole);
  if (keywordOnly > 0) {
    notes.push(`${integer.format(keywordOnly)} with an id from an LDraw keyword only`);
  }
  const inFile = `${counted(parts, "part", "parts")} in ${counted(catalog.lines.length, "lot", "lots")}`;
  return notes.length === 0 ? inFile : `${inFile} · ${notes.join(" · ")}`;
}

type PanelScope = Exclude<BomScope["kind"], "builder"> | "builders";

function scopeOf(
  kind: PanelScope,
  draft: RegionDraft,
  planId: string | null,
  builder: number | null | undefined,
): BomScope | string {
  switch (kind) {
    case "builders":
      return builder === undefined ? { kind: "world" } : { kind: "builder", builder };
    case "world":
      return { kind: "world" };
    case "selection":
      return { kind: "selection" };
    case "region": {
      const parsed = regionOf(draft);
      return typeof parsed === "string" ? parsed : { kind: "region", region: parsed };
    }
    case "plan":
      return planId === null ? { kind: "world" } : { kind: "plan", planId };
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled scope ${String(unhandled)}`);
    }
  }
}

function scopeKeyOf(
  kind: PanelScope,
  draft: RegionDraft,
  plan: PlanRegion | null,
  selectionLabel: string | null,
  builder: number | null | undefined,
): string {
  switch (kind) {
    case "builders":
      return builder === undefined ? "builders" : `builder:${builder ?? "unowned"}`;
    case "world":
      return kind;
    case "selection":
      return `${kind}:${selectionLabel ?? ""}`;
    case "region":
      return `${kind}:${REGION_FIELDS.map((field) => draft[field]).join(",")}`;
    case "plan":
      return planScopeKey(plan?.id ?? "");
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled scope ${String(unhandled)}`);
    }
  }
}

function planScopeKey(planId: string): string {
  return `plan:${planId}`;
}

interface LiveList {
  readonly scopeKey: string;
  readonly world: number;
  readonly key: string;
  readonly bom: BillOfMaterials | null;
  readonly error: string | null;
}

interface LiveView {
  readonly bom: BillOfMaterials | null;
  readonly context: string;
  readonly error: string | null;
  readonly updating: boolean;
}

function useLiveList(
  service: IBomService,
  source: IBomSource,
  scope: BomScope | string,
  scopeKey: string,
  key: string,
  world: number,
): LiveView {
  const [list, setList] = useState<LiveList | null>(null);
  useEffect(() => {
    if (typeof scope === "string") return;
    let current = true;
    let frame = 0;
    let timer = 0;
    const refresh = (): void => {
      if (!current) return;
      service.billOfMaterials(source, scope).then(
        (bom) => current && setList({ scopeKey, world, key, bom, error: null }),
        (error: unknown) =>
          current && setList({ scopeKey, world, key, bom: null, error: String(error) }),
      );
    };
    frame = requestAnimationFrame(() => {
      timer = window.setTimeout(refresh, 0);
    });
    return () => {
      current = false;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [service, source, scope, scopeKey, key, world]);
  if (typeof scope === "string") return { bom: null, context: "", error: scope, updating: false };
  const shown = list?.scopeKey === scopeKey ? list : null;
  return {
    bom: shown?.bom ?? null,
    context: shown ? `${shown.world} ${shown.scopeKey}` : "",
    error: shown?.error ?? null,
    updating: shown?.key !== key,
  };
}

function UnloadedLines({ lines }: { readonly lines: ReadonlyArray<UnloadedLine> }) {
  if (lines.length === 0) return null;
  const placements = lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <details className="bom-unloaded" data-unloaded={placements} open>
      <summary className="plan-errors">
        {integer.format(placements)} {placements === 1 ? "placement" : "placements"} not loaded
      </summary>
      <p>
        The world file holds {placements === 1 ? "a placement" : "placements"} this catalog has no
        part or colour for, so {placements === 1 ? "its" : "their"} parts aren't in this list or the
        Rebrickable and BrickLink files. The spreadsheet lists {placements === 1 ? "it" : "them"}.
      </p>
      <ul>
        {lines.map((line) => (
          <li key={`${line.ref}-${line.ldrawColor}`} data-part={line.ref}>
            {line.quantity}× {line.label}
          </li>
        ))}
      </ul>
    </details>
  );
}

function LeftOutLines({ lines }: { readonly lines: ReadonlyArray<LeftOutLine> }) {
  if (lines.length === 0) return null;
  const pieces = lines.reduce((sum, line) => sum + line.quantity, 0);
  const one = pieces === 1;
  return (
    <details className="bom-unloaded bom-left-out" data-left-out={pieces} open>
      <summary className="plan-errors">
        {integer.format(pieces)} {one ? "layout piece" : "layout pieces"} left out
      </summary>
      <p>
        {one ? "A piece" : "Pieces"} of an imported layout couldn't be placed where the file puts{" "}
        {one ? "it" : "them"}, so {one ? "its" : "their"} parts aren't in this list or the
        Rebrickable and BrickLink files. The spreadsheet lists {one ? "it" : "them"}.
      </p>
      <ul>
        {lines.map((line) => (
          <li key={leftOutKey(line)} data-piece={line.name}>
            {integer.format(line.quantity)}× {line.name} from {line.layout}: {line.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

function unmappedColourLabel(names: PartNames, ldrawColor: number): string {
  return ldrawColor === MAIN_COLOR
    ? `in the main colour (${MAIN_COLOR}), which its file never sets`
    : colourLabel(names, ldrawColor);
}

function UnmappedLines({
  catalog,
  name,
  names,
}: {
  readonly catalog: CatalogBom;
  readonly name: string;
  readonly names: PartNames;
}) {
  if (catalog.unmapped.length === 0) return null;
  return (
    <details>
      <summary>
        Not in the {name} file ({integer.format(catalog.unmapped.length)})
      </summary>
      <ul>
        {catalog.unmapped.map((line) => (
          <li
            key={`${line.part}-${line.ldrawColor}-${line.expandedFrom ?? ""}`}
            data-part={line.part}
          >
            {line.quantity}× {partLabel(names, line.part)},{" "}
            {unmappedColourLabel(names, line.ldrawColor)}{" "}
            <span className="bom-meta">
              {line.notSoldAlone
                ? "(not sold alone)"
                : `(no ${name} ${MISSING_TEXT[line.missing]} id)`}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

const MISSING_TEXT: Readonly<Record<UnmappedLine["missing"], string>> = {
  part: "part",
  color: "colour",
  "part-and-color": "part or colour",
};

function glanceText(bom: BillOfMaterials | null, error: string | null, updating: boolean): string {
  if (error !== null) return "can't count";
  if (bom === null) return updating ? "counting…" : "";
  const parts = counted(bom.parts, "part", "parts");
  return bom.parts === bom.placements
    ? parts
    : `${parts} · ${counted(bom.placements, "piece", "pieces")}`;
}

export function BomPanel({
  service,
  ownedParts,
  roster,
  source,
  region,
  selectionLabel,
  plans,
  thumbnails,
  defaultOpen = true,
}: BomPanelProps) {
  const plan = useActivePlan(plans);
  const offersRegion = region !== undefined;
  const builders = useRoster(roster);
  const offersBuilders = builders.length > 0;
  const [chosenKind, setScopeKind] = useState<PanelScope>(region ? "region" : "world");
  const scopeKind =
    (chosenKind === "plan" && !plan) ||
    (chosenKind === "selection" && selectionLabel === null) ||
    (chosenKind === "builders" && !offersBuilders)
      ? "world"
      : chosenKind;
  const world = source.bomWorld();
  const [chosenBuilder, setChosenBuilder] = useState<{
    readonly world: number;
    readonly builder: number | null;
  } | null>(null);
  const builder = chosenBuilder?.world === world ? chosenBuilder.builder : undefined;
  const setBuilder = (next: number | null | undefined): void =>
    setChosenBuilder(next === undefined ? null : { world, builder: next });
  const byBuilder = scopeKind === "builders";
  const overview = byBuilder && builder === undefined;
  const member = byBuilder && builder !== undefined ? memberName(builders, builder) : null;
  const [draft, setDraft] = useState<RegionDraft>(() => draftOf(region ?? null));
  const planVersion = usePlanVersion(plans);
  const scopeKey = scopeKeyOf(scopeKind, draft, plan, selectionLabel, builder);
  const revision = `${source.bomRevision(byBuilder ? "builder" : scopeKind)} ${byBuilder ? `${planVersion} ${builders.map((found) => `${found.id}:${found.name}`).join(",")}` : ""}`;
  const key = `${scopeKey} ${revision} ${scopeKind === "plan" ? planVersion : 0} ${source.exportName()}`;
  const planId = plan?.id ?? null;
  const scope = useMemo(
    () => scopeOf(scopeKind, draft, planId, builder),
    [scopeKind, draft, planId, builder],
  );
  const { bom, context, error, updating } = useLiveList(
    service,
    source,
    scope,
    scopeKey,
    key,
    world,
  );
  const [chosenOpen, setChosenOpen] = useState<boolean | null>(null);
  const open = chosenOpen ?? defaultOpen;

  return (
    <section
      className="bom"
      aria-label="Parts list"
      aria-busy={updating}
      data-parts-list={updating ? "updating" : "current"}
      data-scope={scopeKey}
      data-members={overview ? "overview" : "none"}
    >
      <InspectorSection
        title="Parts list"
        className="bom-fold"
        aria-label={undefined}
        glance={
          <span className="bom-glance" data-parts-glance={bom?.parts ?? ""}>
            {overview
              ? counted(builders.length, "builder", "builders")
              : glanceText(bom, error, updating)}
          </span>
        }
        open={open}
        onOpenChange={(shown) => {
          if (shown !== open) setChosenOpen(shown);
        }}
      >
        <div className="bom-controls" role="radiogroup" aria-label="Count parts in">
          <label>
            <input
              type="radio"
              name="bom-scope"
              value="world"
              checked={scopeKind === "world"}
              onChange={() => setScopeKind("world")}
            />
            World
          </label>
          {offersRegion && (
            <label>
              <input
                type="radio"
                name="bom-scope"
                value="region"
                checked={scopeKind === "region"}
                onChange={() => setScopeKind("region")}
              />
              Region (LDU, placement origins)
            </label>
          )}
          {selectionLabel !== null && (
            <label>
              <input
                type="radio"
                name="bom-scope"
                value="selection"
                checked={scopeKind === "selection"}
                onChange={() => setScopeKind("selection")}
              />
              Selection ({selectionLabel})
            </label>
          )}
          {plan !== null && (
            <label>
              <input
                type="radio"
                name="bom-scope"
                value="plan"
                checked={scopeKind === "plan"}
                onChange={() => setScopeKind("plan")}
              />
              Plan ({plan.name})
            </label>
          )}
          {offersBuilders && (
            <label>
              <input
                type="radio"
                name="bom-scope"
                value="builders"
                checked={byBuilder}
                onChange={() => {
                  setBuilder(undefined);
                  setScopeKind("builders");
                }}
              />
              By builder
            </label>
          )}
        </div>
        {overview && (
          <MemberOverview
            service={service}
            source={source}
            builders={builders}
            revision={revision}
            onOpen={setBuilder}
          />
        )}
        {byBuilder && builder !== undefined && member !== null && (
          <div className="member-head">
            <button type="button" onClick={() => setBuilder(undefined)}>
              All builders
            </button>
            <MemberSwatch color={memberColor(builders, builder)} />
            <strong className="member-name">{member}</strong>
            {bom && (
              <button
                type="button"
                onClick={() =>
                  openMemberSheets([{ member, color: memberColor(builders, builder), bom }])
                }
              >
                Open member sheet
              </button>
            )}
          </div>
        )}
        {byBuilder && builder === null && (
          <p className="bom-note">
            Trains have no owner yet, so they are listed here with every model, laid track piece and
            table nobody owns.
          </p>
        )}
        {member !== null && bom && bom.brought.length > 0 && (
          <ul className="member-named" aria-label="Named models">
            {bom.brought.map((model) => (
              <li key={`${model.name}\u0000${model.model}`}>
                {integer.format(model.quantity)}× {model.name}{" "}
                <span className="bom-meta">{model.model}</span>
              </li>
            ))}
          </ul>
        )}
        {member !== null && bom && bom.broughtTables.length > 0 && (
          <ul
            className="member-named"
            aria-label={builder === null ? "Tables nobody brings yet" : "Tables to bring"}
          >
            {bom.broughtTables.map(({ what, names }) => (
              <li key={what}>
                {integer.format(names.length)}× table, {what}{" "}
                <span className="bom-meta">{names.join(", ")}</span>
              </li>
            ))}
          </ul>
        )}
        {scopeKind === "region" && (
          <div className="bom-region">
            {REGION_FIELDS.map((field) => (
              <label key={field}>
                {field}
                <input
                  name={field}
                  inputMode="numeric"
                  value={draft[field]}
                  onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
                />
              </label>
            ))}
          </div>
        )}
        {error && <p className="error">{error}</p>}
        {bom && <UnloadedLines lines={bom.unloaded} />}
        {bom && <LeftOutLines lines={bom.leftOut} />}
        {bom?.shopping && <ShoppingLines list={bom.shopping} thumbnails={thumbnails} />}
        <div role="status">
          {bom && (
            <dl>
              <div>
                <dt>Placements</dt>
                <dd data-placements={bom.placements - bom.vehicles} data-vehicles={bom.vehicles}>
                  {placementsText(bom)}
                </dd>
              </div>
              <div>
                <dt>Parts placed</dt>
                <dd data-parts={bom.parts}>
                  {integer.format(bom.parts)} in{" "}
                  {counted(bom.ldraw.length, "part and colour line", "part and colour lines")}
                </dd>
              </div>
              <div>
                <dt>Parts to get</dt>
                <dd>{toGetText(bom)}</dd>
              </div>
              <div>
                <dt>Rebrickable file</dt>
                <dd>{catalogText(bom.rebrickable, "Rebrickable", bom.rebrickable.folded, 0)}</dd>
              </div>
              <div>
                <dt>BrickLink file</dt>
                <dd>
                  {catalogText(bom.bricklink, "BrickLink", bom.rebrickable.folded, bom.soldWhole)}
                </dd>
              </div>
            </dl>
          )}
        </div>
        {bom && (
          <>
            {bom.tables && <BomTables needs={bom.tables} />}
            <PartsListDownloads
              title={
                member === null
                  ? "Whole list"
                  : builder === null
                    ? "Unowned list"
                    : `${member}'s list`
              }
              files={bom.files}
              stem={bom.name}
            />
            {bom.rebrickable.custom.length > 0 && (
              <details data-kind="customParts" open>
                <summary>
                  Custom parts, can't be bought (
                  {integer.format(quantityOf(bom.rebrickable.custom))})
                </summary>
                <ul>
                  {bom.rebrickable.custom.map((line) => (
                    <li key={`${line.part}-${line.ldrawColor}`} data-part={line.part}>
                      <span className="part-badge" data-badge="custom">
                        custom
                      </span>{" "}
                      {line.quantity}× {partLabel(bom.names, line.part)},{" "}
                      {colourLabel(bom.names, line.ldrawColor)}
                    </li>
                  ))}
                </ul>
                <p className="bom-note">
                  These come from your own files, not the LDraw library, so no shop sells them and
                  the Rebrickable and BrickLink files leave them out.
                </p>
              </details>
            )}
            {bom.lsynth.length > 0 && (
              <details data-kind="lsynth" open>
                <summary title="Each listed once, rather than per segment">
                  Hoses and strings ({integer.format(bom.lsynth.length)})
                </summary>
                <ul>
                  {bom.lsynth.map((line) => (
                    <li
                      key={`${line.sourceId} ${line.label} ${line.ldrawColor}`}
                      data-lsynth={line.label}
                    >
                      {line.quantity}× {line.label} · {line.colorName} · {line.shortSource} ·{" "}
                      {integer.format(line.segmentsNotCounted)} segments not counted
                      {line.unverified ? " · unverified shape" : ""}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {bom.pieces.length > 0 && (
              <details data-kind="pieces" open>
                <summary>
                  Pieces of parts, not counted ({integer.format(quantityOf(bom.pieces))})
                </summary>
                <ul>
                  {bom.pieces.map((line) => (
                    <li
                      key={`${line.sourceId} ${line.part} ${line.ldrawColor}`}
                      data-part={line.part}
                    >
                      {integer.format(line.quantity)}× {partLabel(bom.names, line.part)},{" "}
                      {colourLabel(bom.names, line.ldrawColor)} · {line.shortSource}
                    </li>
                  ))}
                </ul>
                <p className="bom-note">
                  LDraw draws a hose, chain or string in sections and some parts in pieces. No shop
                  sells a piece alone, so these aren't counted and the Rebrickable and BrickLink
                  files leave them out. Count each whole hose, chain or part yourself.
                </p>
              </details>
            )}
            {bom.rebrickable.thirdParty.length > 0 && (
              <details data-kind="thirdPartyParts" open>
                <summary>
                  Third-party parts ({integer.format(bom.rebrickable.thirdParty.length)})
                </summary>
                <ul>
                  {bom.rebrickable.thirdParty.map((line) => (
                    <li key={`${line.part}-${line.ldrawColor}`} data-part={line.part}>
                      <span className="part-badge" data-badge="third-party">
                        third-party
                      </span>{" "}
                      {line.quantity}× {line.part} · {line.vendor}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {bom.scope.kind === "plan" && plans !== null && (
              <PlanCheckRows plans={plans} planId={bom.scope.planId} rules={PARTS_LIST_FLAGS} />
            )}
            <UnmappedLines catalog={bom.rebrickable} name="Rebrickable" names={bom.names} />
            <UnmappedLines catalog={bom.bricklink} name="BrickLink" names={bom.names} />
            {bom.uncounted.length > 0 && (
              <details data-kind="uncounted">
                <summary>Not counted ({integer.format(bom.uncounted.length)})</summary>
                <ul>
                  {bom.uncounted.map((item) => (
                    <li
                      key={`${item.source}-${item.item}-${item.ldrawColor ?? ""}`}
                      data-why={item.why}
                      title={item.reason}
                    >
                      {item.quantity === null ? "" : `${integer.format(item.quantity)}× `}
                      {item.item}
                      {item.ldrawColor === null
                        ? ""
                        : `, ${colourLabel(bom.names, item.ldrawColor)}`}{" "}
                      <span className="bom-meta">
                        in {item.source.replace(/^omr:/u, "")}: {UNCOUNTED_WHY_TEXT[item.why]}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
        {!byBuilder && (
          <OwnVsBuy
            service={service}
            ownedParts={ownedParts}
            roster={roster}
            bom={bom}
            context={context}
            stem={bom?.name ?? ""}
          />
        )}
      </InspectorSection>
    </section>
  );
}
